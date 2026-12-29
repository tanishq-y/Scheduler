package com.scheduler.kanban.handoff;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccountPrincipal;
import com.scheduler.kanban.handoff.HandoffModel.*;
import jakarta.validation.Valid;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
class HandoffController {
    private final HandoffRoutes routes;
    private final HandoffViews views;
    private final HandoffWorkflow workflow;

    HandoffController(HandoffRoutes routes, HandoffViews views, HandoffWorkflow workflow) {
        this.routes = routes;
        this.views = views;
        this.workflow = workflow;
    }

    @GetMapping("/workspaces/{workspace}/handoff-routes")
    List<RouteReadiness> routes(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace) {
        return routes.adminRoutes(actor.id(), workspace);
    }

    @GetMapping("/workspaces/{workspace}/handoff-routes/candidates")
    List<Candidate> routeCandidates(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @RequestParam UUID boardId) {
        return routes.adminCandidates(actor.id(), workspace, boardId);
    }

    @PostMapping("/workspaces/{workspace}/handoff-routes")
    @ResponseStatus(HttpStatus.CREATED)
    RouteAdmin createRoute(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @Valid @RequestBody RouteInput body) {
        return routes.create(actor.id(), workspace, body);
    }

    @PatchMapping("/workspaces/{workspace}/handoff-routes/{route}")
    RouteAdmin editRoute(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @PathVariable UUID route, @Valid @RequestBody RouteChange body) {
        return routes.edit(actor.id(), workspace, route, body);
    }

    @GetMapping("/boards/{board}/handoff-routes")
    List<RouteAlias> aliases(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return routes.aliases(actor.id(), board);
    }

    @GetMapping("/boards/{board}/handoff-drafts")
    List<Draft> drafts(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return views.drafts(actor.id(), board);
    }

    @PostMapping("/boards/{board}/handoff-drafts")
    @ResponseStatus(HttpStatus.CREATED)
    Draft createDraft(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board,
            @Valid @RequestBody DraftInput body) {
        return workflow.createDraft(actor.id(), board, body);
    }

    @GetMapping("/handoff-drafts/{handoff}")
    Draft draft(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff) {
        return views.draft(actor.id(), handoff);
    }

    @PatchMapping("/handoff-drafts/{handoff}")
    Draft editDraft(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @Valid @RequestBody DraftEdit body) {
        return workflow.editDraft(actor.id(), handoff, body);
    }

    @PostMapping("/handoffs/{handoff}/publish")
    Published publish(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @RequestHeader("Idempotency-Key") UUID key, @Valid @RequestBody Publish body) {
        return workflow.publish(actor.id(), handoff, body, key);
    }

    @GetMapping("/workspaces/{workspace}/handoffs")
    Page<InboxItem> inbox(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @RequestParam(required = false) InboxGroup group,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime beforeAt,
            @RequestParam(required = false) UUID beforeId) {
        return views.inbox(actor.id(), workspace, group, new Cursor(beforeAt, beforeId));
    }

    @GetMapping("/handoffs/{handoff}")
    Shared shared(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff) {
        return views.shared(actor.id(), handoff);
    }

    @GetMapping("/handoffs/{handoff}/history")
    Page<Event> history(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime beforeAt,
            @RequestParam(required = false) UUID beforeId) {
        return views.history(actor.id(), handoff, new Cursor(beforeAt, beforeId));
    }

    @PostMapping("/handoffs/{handoff}/deadline-proposals")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void propose(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff, @Valid @RequestBody DateInput body) {
        workflow.propose(actor.id(), handoff, body);
    }

    @PostMapping("/deadline-proposals/{proposal}/accept")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void accept(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID proposal) {
        workflow.resolve(actor.id(), proposal, true);
    }

    @PostMapping("/deadline-proposals/{proposal}/decline")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void decline(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID proposal) {
        workflow.resolve(actor.id(), proposal, false);
    }

    @PostMapping("/handoffs/{handoff}/messages")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void message(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff,
            @RequestHeader(value = "Idempotency-Key", required = false) UUID key, @Valid @RequestBody MessageInput body) {
        workflow.message(actor.id(), handoff, key, body);
    }

    @PostMapping("/handoffs/{handoff}/cancel")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cancel(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID handoff, @Valid @RequestBody Cancellation body) {
        workflow.cancel(actor.id(), handoff, body);
    }

    @GetMapping("/boards/{board}/handoff-participants")
    List<Recovery> recovery(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return views.recovery(actor.id(), board);
    }

    @GetMapping("/boards/{board}/handoff-participants/candidates")
    List<Candidate> recoveryCandidates(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return routes.recoveryCandidates(actor.id(), board);
    }

    @PatchMapping("/boards/{board}/handoff-participants/{handoff}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void reassign(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board, @PathVariable UUID handoff,
            @Valid @RequestBody Reassignment body) {
        workflow.reassign(actor.id(), board, handoff, body);
    }
}
