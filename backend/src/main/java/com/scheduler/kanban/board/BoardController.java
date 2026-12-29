package com.scheduler.kanban.board;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.UUID;

import com.scheduler.kanban.access.AccountPrincipal;
import com.scheduler.kanban.board.BoardModel.*;
import jakarta.validation.Valid;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
class BoardController {
    private final BoardWorkflow workflow;

    BoardController(BoardWorkflow workflow) {
        this.workflow = workflow;
    }

    @GetMapping("/boards/{board}/kanban")
    Snapshot kanban(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board,
            @RequestParam(required = false) String q, @RequestParam(required = false) UUID assignee,
            @RequestParam(required = false) Category status, @RequestParam(required = false) UUID label,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate dueBefore) {
        return workflow.snapshot(actor.id(), board, new Filters(q, assignee, status, label, dueBefore));
    }

    @PatchMapping("/boards/{board}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void renameBoard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @Valid @RequestBody Name body) {
        workflow.renameBoard(actor.id(), board, body);
    }

    @PostMapping("/boards/{board}/reorder")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void reorderBoard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @Valid @RequestBody Reorder body) {
        workflow.reorderBoard(actor.id(), board, body);
    }

    @PostMapping("/boards/{board}/archive")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void archiveBoard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @Valid @RequestBody Version body) {
        workflow.archiveBoard(actor.id(), board, body);
    }

    @GetMapping("/boards/{board}/archive-impact")
    BoardWorkflow.ArchiveImpact archiveImpact(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return workflow.archiveImpact(actor.id(), board);
    }

    @PostMapping("/boards/{board}/columns")
    @ResponseStatus(HttpStatus.CREATED)
    Column addColumn(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @Valid @RequestBody ColumnInput body) {
        return workflow.addColumn(actor.id(), board, body);
    }

    @PatchMapping("/boards/{board}/columns/{column}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void renameColumn(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @PathVariable UUID column,
            @Valid @RequestBody Name body) {
        workflow.renameColumn(actor.id(), board, column, body);
    }

    @PostMapping("/boards/{board}/columns/{column}/reorder")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void reorderColumn(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @PathVariable UUID column,
            @Valid @RequestBody Reorder body) {
        workflow.reorderColumn(actor.id(), board, column, body);
    }

    @PostMapping("/boards/{board}/columns/{column}/archive")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void archiveColumn(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @PathVariable UUID column,
            @Valid @RequestBody Version body) {
        workflow.archiveColumn(actor.id(), board, column, body);
    }

    @PostMapping("/boards/{board}/labels")
    @ResponseStatus(HttpStatus.CREATED)
    Label addLabel(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @Valid @RequestBody LabelInput body) {
        return workflow.addLabel(actor.id(), board, body);
    }

    @PostMapping("/boards/{board}/columns/{column}/cards")
    @ResponseStatus(HttpStatus.CREATED)
    Card addCard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @PathVariable UUID column,
            @Valid @RequestBody CardInput body) {
        return workflow.addCard(actor.id(), board, column, body);
    }

    @GetMapping("/cards/{card}")
    Card card(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card) {
        return workflow.card(actor.id(), card);
    }

    @PatchMapping("/cards/{card}")
    Card editCard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @Valid @RequestBody CardInput body) {
        return workflow.editCard(actor.id(), card, body);
    }

    @PostMapping("/cards/{card}/move")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void moveCard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @Valid @RequestBody Move body) {
        workflow.moveCard(actor.id(), card, body);
    }

    @PostMapping("/cards/{card}/archive")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void archiveCard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @Valid @RequestBody Version body) {
        workflow.archiveCard(actor.id(), card, body);
    }

    @GetMapping("/cards/{card}/comments")
    Page<Comment> comments(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime beforeAt,
            @RequestParam(required = false) UUID beforeId) {
        return workflow.comments(actor.id(), card, new Cursor(beforeAt, beforeId));
    }

    @PostMapping("/cards/{card}/comments")
    @ResponseStatus(HttpStatus.CREATED)
    Comment addComment(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @Valid @RequestBody CommentInput body) {
        return workflow.addComment(actor.id(), card, body);
    }

    @GetMapping("/cards/{card}/activity")
    Page<Activity> cardActivity(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime beforeAt,
            @RequestParam(required = false) UUID beforeId) {
        return workflow.cardActivity(actor.id(), card, new Cursor(beforeAt, beforeId));
    }

    @GetMapping("/boards/{board}/activity")
    Page<Activity> boardActivity(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime beforeAt,
            @RequestParam(required = false) UUID beforeId) {
        return workflow.activityPage(actor.id(), board, null, new Cursor(beforeAt, beforeId));
    }
}
