package com.scheduler.kanban.notification;

import java.time.OffsetDateTime;
import java.util.UUID;

import com.scheduler.kanban.access.AccountPrincipal;
import com.scheduler.kanban.api.ApiProblem;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api/v1")
class NotificationController {
    private final NotificationInbox inbox;
    private final LiveStreams streams;

    NotificationController(NotificationInbox inbox, LiveStreams streams) {
        this.inbox = inbox;
        this.streams = streams;
    }

    @GetMapping("/notifications")
    NotificationInbox.Inbox notifications(@AuthenticationPrincipal AccountPrincipal actor,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime beforeAt,
            @RequestParam(required = false) UUID beforeId, HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        return inbox.list(actor.id(), beforeAt, beforeId);
    }

    @PostMapping("/notifications/{event}/read")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void markRead(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID event) {
        inbox.markRead(actor.id(), event);
    }

    @GetMapping(path = "/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    SseEmitter events(@AuthenticationPrincipal AccountPrincipal actor, HttpServletRequest request, HttpServletResponse response) {
        var session = request.getSession(false);
        if (session == null) throw new ApiProblem(HttpStatus.UNAUTHORIZED, "SIGN_IN_REQUIRED", "Sign in to continue.");
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("X-Accel-Buffering", "no");
        return streams.open(actor, session.getId());
    }
}
