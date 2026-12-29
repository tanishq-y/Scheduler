package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.api.ApiProblem.conflict;
import static com.scheduler.kanban.api.ApiProblem.forbidden;
import static com.scheduler.kanban.api.ApiProblem.invalid;
import static com.scheduler.kanban.api.ApiProblem.missing;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

import com.scheduler.kanban.api.ApiProblem;
import com.scheduler.kanban.access.AccessPolicy;
import com.scheduler.kanban.handoff.HandoffAccess.Row;
import com.scheduler.kanban.handoff.HandoffModel.Side;
import com.scheduler.kanban.handoff.HandoffModel.Status;
import com.scheduler.kanban.notification.Outbox;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

@Service
class Attachments {
    static final int MAX_BUNDLE = 5;
    private static final int MAX_BYTES = 10 * 1024 * 1024;
    private static final byte[] PDF = "%PDF-".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] PNG = {(byte) 137, 80, 78, 71, 13, 10, 26, 10};

    private final JdbcClient jdbc;
    private final AccessPolicy policy;
    private final HandoffAccess access;
    private final PrivateObjects objects;
    private final Outbox outbox;
    private final TransactionTemplate write;
    private final TransactionTemplate read;

    Attachments(JdbcClient jdbc, AccessPolicy policy, HandoffAccess access, PrivateObjects objects,
            Outbox outbox, PlatformTransactionManager transactions) {
        this.jdbc = jdbc;
        this.policy = policy;
        this.access = access;
        this.objects = objects;
        this.outbox = outbox;
        this.write = new TransactionTemplate(transactions);
        this.read = new TransactionTemplate(transactions);
        this.read.setReadOnly(true);
        this.read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    List<FileSummary> cardFiles(UUID actor, UUID card) {
        return read.execute(tx -> {
            policy.board(actor, policy.cardBoard(card));
            return jdbc.sql("""
                    SELECT id, filename, content_type, byte_size FROM files
                    WHERE card_id = :card AND state = 'ATTACHED' ORDER BY created_at, id
                    """).param("card", card).query(FileSummary.class).list();
        });
    }

    FileSummary uploadCard(UUID actor, UUID card, MultipartFile file) {
        policy.boardWriter(actor, policy.cardBoard(card));
        var upload = validate(file);
        FileRow row = reserve(UUID.randomUUID(), actor, Kind.CARD, card, null, upload.summary(), upload.checksum());
        objects.put(row.objectKey(), row.contentType(), upload.bytes());
        return finish(row);
    }

    FileSummary uploadEvidence(UUID actor, UUID handoff, MultipartFile file, UUID uploadId) {
        requireEvidenceWriter(actor, access.find(handoff));
        var upload = validate(file);
        FileRow row = reserve(uploadId == null ? UUID.randomUUID() : uploadId, actor, Kind.EVIDENCE, null, handoff,
                upload.summary(), upload.checksum());
        if (row.state() == State.STAGED) return row.summary();
        try {
            objects.put(row.objectKey(), row.contentType(), upload.bytes());
            return finish(row);
        } catch (RuntimeException failure) {
            jdbc.sql("UPDATE files SET state = 'DELETING', expires_at = clock_timestamp() WHERE id = :id AND state = 'UPLOADING'")
                    .param("id", row.id()).update();
            throw failure;
        }
    }

    FileSummary copyToBrief(UUID actor, UUID handoff, UUID source) {
        FileRow original = read.execute(tx -> {
            Row draft = access.find(handoff);
            access.requireDraft(actor, draft);
            FileRow file = find(source);
            if (file.kind() != Kind.CARD || file.state() != State.ATTACHED
                    || !draft.sourceBoardId().equals(policy.cardBoard(file.cardId()))) throw missing();
            policy.board(actor, draft.sourceBoardId());
            return file;
        });
        FileRow copy = reserve(UUID.randomUUID(), actor, Kind.BRIEF, null, handoff, original.summary(), original.checksum());
        objects.put(copy.objectKey(), copy.contentType(), objects.get(original.objectKey()));
        return finish(copy);
    }

    List<FileSummary> briefFiles(UUID actor, UUID handoff) {
        return read.execute(tx -> {
            Row row = access.find(handoff);
            State state = row.status() == Status.DRAFT ? State.STAGED : State.ATTACHED;
            if (state == State.STAGED) access.requireDraft(actor, row);
            else access.sharedSide(actor, row);
            return jdbc.sql("""
                    SELECT id, filename, content_type, byte_size FROM files
                    WHERE handoff_id = :handoff AND kind = 'BRIEF' AND state = :state
                        AND (state = 'ATTACHED' OR expires_at > clock_timestamp())
                    ORDER BY created_at, id
                    """).param("handoff", handoff).param("state", state.name()).query(FileSummary.class).list();
        });
    }

    List<FileSummary> deliveryFiles(UUID delivery) {
        return jdbc.sql("""
                SELECT id, filename, content_type, byte_size FROM files
                WHERE delivery_id = :id AND state = 'ATTACHED' ORDER BY created_at, id
                """).param("id", delivery).query(FileSummary.class).list();
    }

    List<FileSummary> stagedEvidence(UUID actor, UUID handoff) {
        return read.execute(tx -> {
            requireEvidenceWriter(actor, access.find(handoff));
            return jdbc.sql("""
                    SELECT id, filename, content_type, byte_size FROM files WHERE handoff_id = :handoff
                        AND uploader_id = :actor AND kind = 'EVIDENCE' AND state = 'STAGED'
                        AND expires_at > clock_timestamp() ORDER BY created_at, id
                    """).param("handoff", handoff).param("actor", actor).query(FileSummary.class).list();
        });
    }

    void pinBrief(UUID handoff, UUID actor, List<UUID> selected) {
        List<UUID> ready = jdbc.sql("""
                SELECT id FROM files WHERE handoff_id = :handoff AND uploader_id = :actor
                    AND kind = 'BRIEF' AND state = 'STAGED' AND expires_at > clock_timestamp()
                ORDER BY id
                """).param("handoff", handoff).param("actor", actor).query(UUID.class).list();
        if (!ready.equals(selected)) throw conflict("BRIEF_FILES_CHANGED", "Reload the shared preview and check its attachments.");
        if (selected.isEmpty()) return;
        int pinned = jdbc.sql("""
                UPDATE files SET state = 'ATTACHED'
                WHERE handoff_id = :handoff AND uploader_id = :actor AND kind = 'BRIEF'
                    AND id IN (:ids) AND state = 'STAGED' AND expires_at > clock_timestamp()
                """).param("handoff", handoff).param("actor", actor).param("ids", selected).update();
        if (pinned != selected.size()) throw conflict("BRIEF_FILES_CHANGED", "Reload the shared preview and check its attachments.");
    }

    void pinEvidence(UUID handoff, UUID actor, UUID delivery, List<UUID> ids) {
        var pending = jdbc.sql("""
                SELECT id, state FROM files WHERE handoff_id = :handoff AND uploader_id = :actor AND kind = 'EVIDENCE'
                    AND state IN ('STAGED', 'UPLOADING') AND expires_at > clock_timestamp() ORDER BY id
                """).param("handoff", handoff).param("actor", actor).query(StagedFile.class).list();
        if (pending.stream().anyMatch(file -> file.state() == State.UPLOADING)) {
            throw conflict("EVIDENCE_UPLOAD_IN_PROGRESS", "An evidence upload is still in progress. Check the staged files and try again.");
        }
        if (!pending.stream().map(StagedFile::id).toList().equals(ids)) {
            throw conflict("EVIDENCE_FILES_CHANGED", "The staged files changed. Review the exact attachment list and submit again.");
        }
        if (ids.isEmpty()) return;
        int attached = jdbc.sql("""
                UPDATE files SET state = 'ATTACHED', delivery_id = :delivery
                WHERE id IN (:ids) AND handoff_id = :handoff AND uploader_id = :actor
                    AND kind = 'EVIDENCE' AND state = 'STAGED' AND expires_at > clock_timestamp()
                """).param("ids", ids).param("handoff", handoff).param("actor", actor).param("delivery", delivery).update();
        if (attached != ids.size()) throw conflict("EVIDENCE_FILES_CHANGED", "A staged file expired. Review the attachment list before submitting again.");
    }

    void discard(UUID actor, UUID handoff, UUID file) {
        write.executeWithoutResult(tx -> {
            Row row = access.lock(handoff);
            FileRow staged = find(file);
            if (staged.state() != State.STAGED || !actor.equals(staged.uploaderId())
                    || !handoff.equals(staged.handoffId())) throw missing();
            if (staged.kind() == Kind.BRIEF) {
                access.requireDraft(actor, row);
                touchDraft(handoff);
            } else {
                access.sharedSide(actor, row);
            }
            jdbc.sql("UPDATE files SET state = 'DELETING', expires_at = clock_timestamp() WHERE id = :id")
                    .param("id", file).update();
        });
    }

    Download download(UUID actor, UUID id) {
        FileRow file = read.execute(tx -> {
            FileRow row = find(id);
            if (row.state() == State.ATTACHED) {
                if (row.kind() == Kind.CARD) policy.board(actor, policy.cardBoard(row.cardId()));
                else access.sharedSide(actor, access.find(row.handoffId()));
            } else {
                if (row.state() != State.STAGED || !row.live() || !actor.equals(row.uploaderId())) throw missing();
                Row handoff = access.find(row.handoffId());
                if (row.kind() == Kind.BRIEF) access.requireDraft(actor, handoff);
                else access.sharedSide(actor, handoff);
            }
            return row;
        });
        return new Download(file.summary(), objects.get(file.objectKey()));
    }

    @Scheduled(fixedDelayString = "${KANBAN_FILE_CLEANUP_INTERVAL_MS:900000}")
    void cleanExpired() {
        List<Cleanup> expired = jdbc.sql("""
                UPDATE files SET state = 'DELETING', expires_at = clock_timestamp() + interval '15 minutes'
                WHERE id IN (
                    SELECT id FROM files WHERE state <> 'ATTACHED' AND expires_at <= clock_timestamp()
                    ORDER BY expires_at, id LIMIT 25 FOR UPDATE SKIP LOCKED
                ) RETURNING id, object_key
                """).query(Cleanup.class).list();
        for (Cleanup file : expired) {
            try {
                objects.delete(file.objectKey());
                jdbc.sql("DELETE FROM files WHERE id = :id AND state = 'DELETING'").param("id", file.id()).update();
            } catch (ApiProblem unavailable) {
                // Keep the claim for the next sweep once its retry time arrives.
            }
        }
    }

    private FileRow reserve(UUID id, UUID actor, Kind kind, UUID card, UUID handoff, FileSummary file, String checksum) {
        String key = kind.name().toLowerCase(Locale.ROOT) + "/" + (card == null ? handoff : card) + "/" + id;
        return write.execute(tx -> {
            authorizeUpload(actor, kind, card, handoff);
            int inserted = jdbc.sql("""
                    INSERT INTO files (id, object_key, uploader_id, filename, content_type, byte_size, checksum,
                        kind, state, card_id, handoff_id, expires_at)
                    VALUES (:id, :key, :actor, :filename, :type, :size, :checksum, :kind, 'UPLOADING', :card, :handoff,
                        clock_timestamp() + CASE WHEN :kind = 'EVIDENCE' THEN interval '10 minutes' ELSE interval '24 hours' END)
                    ON CONFLICT (id) DO NOTHING
                    """).param("id", id).param("key", key).param("actor", actor).param("filename", file.filename())
                    .param("type", file.contentType()).param("size", file.byteSize()).param("checksum", checksum)
                    .param("kind", kind.name()).param("card", card).param("handoff", handoff).update();
            FileRow row = find(id);
            if (inserted == 1) return row;
            if (kind != Kind.EVIDENCE || row.kind() != kind || !actor.equals(row.uploaderId())
                    || !handoff.equals(row.handoffId()) || !checksum.equals(row.checksum()) || !file.filename().equals(row.filename())) {
                throw conflict("UPLOAD_ID_USED", "Start a new upload for this file.");
            }
            if (row.live() && row.state() == State.STAGED) return row;
            if (row.live() && row.state() == State.UPLOADING) {
                throw conflict("EVIDENCE_UPLOAD_IN_PROGRESS", "This file is still uploading. Check again before retrying.");
            }
            throw conflict("UPLOAD_EXPIRED", "Start a new upload for this file.");
        });
    }

    private FileSummary finish(FileRow file) {
        return write.execute(tx -> {
            authorizeUpload(file.uploaderId(), file.kind(), file.cardId(), file.handoffId());
            if (file.kind() != Kind.CARD) {
                int staged = jdbc.sql("""
                        SELECT count(*) FROM files WHERE handoff_id = :handoff AND kind = :kind
                            AND uploader_id = :uploader AND state = 'STAGED' AND expires_at > clock_timestamp()
                        """).param("handoff", file.handoffId()).param("kind", file.kind().name())
                        .param("uploader", file.uploaderId()).query(Integer.class).single();
                if (staged >= MAX_BUNDLE) throw invalid("FILE_LIMIT", "Choose at most five files for this bundle.");
            }
            int changed = jdbc.sql("""
                    UPDATE files SET state = :state, expires_at = clock_timestamp() + interval '24 hours'
                    WHERE id = :id AND state = 'UPLOADING' AND expires_at > clock_timestamp()
                    """).param("state", file.kind() == Kind.CARD ? "ATTACHED" : "STAGED").param("id", file.id()).update();
            if (changed != 1) throw conflict("UPLOAD_EXPIRED", "Upload this file again.");
            if (file.kind() == Kind.BRIEF) touchDraft(file.handoffId());
            if (file.kind() == Kind.CARD) {
                outbox.board(file.uploaderId(), policy.cardBoard(file.cardId()), file.cardId(), "CARD_ATTACHMENT_ADDED");
            }
            return file.summary();
        });
    }

    private void authorizeUpload(UUID actor, Kind kind, UUID card, UUID handoff) {
        if (kind == Kind.CARD) {
            UUID board = policy.cardBoard(card);
            policy.lockWorkspace(policy.boardWorkspace(board));
            policy.boardWriter(actor, board);
            if (!jdbc.sql("SELECT archived_at IS NULL FROM cards WHERE id = :id").param("id", card)
                    .query(Boolean.class).single()) throw conflict("CARD_ARCHIVED", "This card is archived.");
        } else {
            Row row = access.lock(handoff);
            if (kind == Kind.BRIEF) access.requireDraft(actor, row);
            else requireEvidenceWriter(actor, row);
        }
    }

    private void requireEvidenceWriter(UUID actor, Row handoff) {
        if (access.sharedSide(actor, handoff) != Side.FULFILLER) throw forbidden();
        if (!handoff.status().acceptsEvidence()) {
            throw conflict("EVIDENCE_NOT_OPEN", "Evidence can be uploaded after the deadline is agreed and before the handoff closes.");
        }
    }

    private void touchDraft(UUID handoff) {
        jdbc.sql("UPDATE handoffs SET version = version + 1, updated_at = clock_timestamp() WHERE id = :id")
                .param("id", handoff).update();
    }

    private FileRow find(UUID id) {
        return jdbc.sql("""
                SELECT id, object_key, uploader_id, filename, content_type, byte_size, checksum, kind, state,
                    card_id, handoff_id, expires_at > clock_timestamp() AS live FROM files WHERE id = :id
                """).param("id", id).query(FileRow.class).optional().orElseThrow(() -> missing());
    }

    private Upload validate(MultipartFile file) {
        if (file.getSize() > MAX_BYTES) throw tooLarge();
        byte[] bytes;
        try (InputStream input = file.getInputStream()) {
            bytes = input.readNBytes(MAX_BYTES + 1);
        } catch (IOException interrupted) {
            throw invalid("UPLOAD_INCOMPLETE", "Retry the file upload.");
        }
        if (bytes.length > MAX_BYTES) throw tooLarge();
        if (bytes.length != file.getSize()) throw invalid("UPLOAD_INCOMPLETE", "Retry the file upload.");
        String name = file.getOriginalFilename();
        if (name != null) {
            name = name.replace((char) 92, '/');
            name = name.substring(name.lastIndexOf('/') + 1).strip();
        }
        if (name == null || name.isEmpty() || name.length() > 180 || name.codePoints().anyMatch(Character::isISOControl)) {
            throw invalid("INVALID_FILENAME", "Use a filename of one to 180 characters.");
        }
        String lower = name.toLowerCase(Locale.ROOT);
        String type = null;
        if (lower.endsWith(".pdf") && startsWith(bytes, PDF)) type = "application/pdf";
        if (lower.endsWith(".png") && startsWith(bytes, PNG)) type = "image/png";
        if (type == null || (file.getContentType() != null && !file.getContentType().equals("application/octet-stream")
                && !file.getContentType().equalsIgnoreCase(type))) {
            throw invalid("INVALID_FILE_TYPE", "Choose a PDF or PNG file with a matching extension and content type.");
        }
        return new Upload(new FileSummary(null, name, type, bytes.length), checksum(bytes), bytes);
    }

    private boolean startsWith(byte[] bytes, byte[] signature) {
        return bytes.length > signature.length && Arrays.equals(bytes, 0, signature.length, signature, 0, signature.length);
    }

    private String checksum(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    private ApiProblem tooLarge() {
        return new ApiProblem(HttpStatus.PAYLOAD_TOO_LARGE, "FILE_TOO_LARGE", "Choose a file of at most 10 MiB.");
    }

    enum Kind { CARD, BRIEF, EVIDENCE }
    enum State { UPLOADING, STAGED, ATTACHED, DELETING }
    record FileSummary(UUID id, String filename, String contentType, long byteSize) {}
    record Download(FileSummary file, byte[] bytes) {}
    private record Upload(FileSummary summary, String checksum, byte[] bytes) {}
    private record Cleanup(UUID id, String objectKey) {}
    private record StagedFile(UUID id, State state) {}
    private record FileRow(UUID id, String objectKey, UUID uploaderId, String filename, String contentType, long byteSize,
            String checksum, Kind kind, State state, UUID cardId, UUID handoffId, boolean live) {
        FileSummary summary() { return new FileSummary(id, filename, contentType, byteSize); }
    }
}
