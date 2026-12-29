package com.scheduler.kanban.handoff;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccountPrincipal;
import com.scheduler.kanban.handoff.Attachments.FileSummary;
import com.scheduler.kanban.handoff.EvidenceWorkflow.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1")
class EvidenceController {
    private final EvidenceWorkflow workflow;
    private final Attachments files;

    EvidenceController(EvidenceWorkflow workflow, Attachments files) {
        this.workflow = workflow;
        this.files = files;
    }

    @GetMapping("/cards/{card}/attachments")
    List<FileSummary> cardFiles(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card) {
        return files.cardFiles(actor.id(), card);
    }

    @PostMapping(path = "/cards/{card}/attachments", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    FileSummary uploadCard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card,
            @RequestParam("file") MultipartFile file) {
        return files.uploadCard(actor.id(), card, file);
    }

    @GetMapping({"/handoff-drafts/{handoff}/attachments", "/handoffs/{handoff}/attachments"})
    List<FileSummary> briefFiles(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff) {
        return files.briefFiles(actor.id(), handoff);
    }

    @PostMapping("/handoff-drafts/{handoff}/attachments")
    @ResponseStatus(HttpStatus.CREATED)
    FileSummary copy(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @Valid @RequestBody Copy body) {
        return files.copyToBrief(actor.id(), handoff, body.fileId());
    }

    @PostMapping(path = "/handoffs/{handoff}/evidence/attachments", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    FileSummary stageEvidence(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @RequestParam("file") MultipartFile file, @RequestParam(required = false) UUID uploadId) {
        return files.uploadEvidence(actor.id(), handoff, file, uploadId);
    }

    @GetMapping("/handoffs/{handoff}/evidence/attachments")
    List<FileSummary> stagedEvidence(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff) {
        return files.stagedEvidence(actor.id(), handoff);
    }

    @DeleteMapping("/handoffs/{handoff}/staged-files/{file}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void discard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff, @PathVariable UUID file) {
        files.discard(actor.id(), handoff, file);
    }

    @GetMapping("/files/{file}")
    ResponseEntity<byte[]> download(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID file) {
        var download = files.download(actor.id(), file);
        var meta = download.file();
        String disposition = ContentDisposition.attachment().filename(meta.filename(), StandardCharsets.UTF_8).build().toString();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION, disposition)
                .contentType(MediaType.parseMediaType(meta.contentType())).contentLength(meta.byteSize()).body(download.bytes());
    }

    @GetMapping("/handoffs/{handoff}/evidence")
    Evidence evidence(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff) {
        return workflow.evidence(actor.id(), handoff);
    }

    @PostMapping("/handoffs/{handoff}/evidence")
    @ResponseStatus(HttpStatus.CREATED)
    Result submit(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @RequestHeader("Idempotency-Key") UUID key, @Valid @RequestBody Submission body) {
        return workflow.submit(actor.id(), handoff, key, body);
    }

    @PostMapping("/handoffs/{handoff}/evidence/request-changes")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void requestChanges(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @Valid @RequestBody ChangeRequest body) {
        workflow.requestChanges(actor.id(), handoff, body);
    }

    @PostMapping("/handoffs/{handoff}/evidence/approve")
    Result approve(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @RequestHeader("Idempotency-Key") UUID key, @Valid @RequestBody Decision body) {
        return workflow.approve(actor.id(), handoff, key, body);
    }

    record Copy(@NotNull UUID fileId) {}
}
