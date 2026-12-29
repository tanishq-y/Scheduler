package com.scheduler.kanban.access;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
class IdentityController {

    private static final String LINK_TOKEN = "[A-Za-z0-9_-]{43}";

    private final AccountLinks links;
    private final LinkMail mail;

    IdentityController(AccountLinks links, LinkMail mail) {
        this.links = links;
        this.mail = mail;
    }

    @GetMapping("/csrf")
    CsrfView csrf(CsrfToken token) {
        return new CsrfView(token.getHeaderName(), token.getToken());
    }

    @GetMapping("/session")
    SessionView session(@AuthenticationPrincipal AccountPrincipal actor) {
        return new SessionView(actor.getUsername(), actor.id());
    }

    @PostMapping("/invitations/accept")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void accept(@Valid @RequestBody AcceptInvitation request, @AuthenticationPrincipal AccountPrincipal actor) {
        links.acceptInvitation(request.token(), request.password(), actor);
    }

    @PostMapping("/password-resets")
    @ResponseStatus(HttpStatus.ACCEPTED)
    void reset(@Valid @RequestBody ResetRequest request) {
        links.issueReset(AccountLinks.normalizeEmail(request.email())).ifPresent(mail::reset);
    }

    @PostMapping("/password-resets/confirm")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void resetPassword(@Valid @RequestBody ResetConfirmation request, HttpServletRequest servletRequest) {
        links.resetPassword(request.token(), request.password());
        HttpSession session = servletRequest.getSession(false);
        if (session != null) {
            session.invalidate();
        }
    }

    record CsrfView(String headerName, String token) {}
    record SessionView(String email, java.util.UUID userId) {}
    record AcceptInvitation(@NotBlank @Pattern(regexp = LINK_TOKEN) String token, @Size(max = 72) String password) {}
    record ResetRequest(@NotBlank @Email @Size(max = 254) String email) {}
    record ResetConfirmation(@NotBlank @Pattern(regexp = LINK_TOKEN) String token,
            @NotBlank @Size(min = 12, max = 72) String password) {}
}
