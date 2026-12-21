package com.scheduler.kanban.board;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.scheduler.kanban.handoff.CardGates;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

final class BoardModel {
    private BoardModel() {}

    enum Category { TODO, ACTIVE, DONE }
    enum Priority { LOW, NORMAL, HIGH, URGENT }

    record Column(UUID id, String title, Category category, int position, long version) {}
    record Board(UUID id, String title, long version) {}
    record Label(UUID id, String name) {}
    record Assignee(UUID id, String email) {}
    record Card(UUID id, UUID columnId, String title, String description, UUID assigneeId,
            Priority priority, LocalDate dueDate, Integer position, long version, boolean archived, List<UUID> labelIds) {}
    record Snapshot(Board board, boolean canWrite, boolean canManage, List<Column> columns,
            List<Card> cards, List<Label> labels, List<Assignee> assignees, Map<UUID, CardGates.Summary> gateSummaries) {}

    record Filters(String q, UUID assignee, Category status, UUID label, LocalDate dueBefore) {}
    record Name(@NotBlank @Size(max = 120) String title, @NotNull @PositiveOrZero Long expectedVersion) {}
    record Version(@NotNull @PositiveOrZero Long expectedVersion) {}
    record Reorder(UUID beforeId, @NotNull @PositiveOrZero Long expectedVersion) {}
    record Move(@NotNull UUID columnId, UUID beforeId, @NotNull @PositiveOrZero Long expectedVersion) {}
    record ColumnInput(@NotBlank @Size(max = 120) String title, @NotNull Category category) {}
    record CardInput(@NotBlank @Size(max = 160) String title, @NotNull @Size(max = 10000) String description,
            UUID assigneeId, @NotNull Priority priority, LocalDate dueDate,
            @NotNull @Size(max = 30) List<@NotNull UUID> labelIds, @PositiveOrZero Long expectedVersion) {}
    record LabelInput(@NotBlank @Size(max = 50) String name) {}
    record CommentInput(@NotBlank @Size(max = 5000) String body) {}
    record Comment(UUID id, String author, String body, OffsetDateTime createdAt) {}
    record Activity(UUID id, String actor, String action, String summary, OffsetDateTime createdAt) {}
    record Cursor(OffsetDateTime beforeAt, UUID beforeId) {}
    record Page<T>(List<T> items, Cursor next) {}
}
