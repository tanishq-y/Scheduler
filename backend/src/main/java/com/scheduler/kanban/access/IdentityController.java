package com.scheduler.kanban.access;

import static com.scheduler.kanban.api.ApiProblem.conflict;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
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
    private final AccountRegistration registration;

    IdentityController(AccountLinks links, LinkMail mail, AccountRegistration registration) {
        this.links = links;
        this.mail = mail;
        this.registration = registration;
    }

    @GetMapping("/csrf")
    CsrfView csrf(CsrfToken token) {
        return new CsrfView(token.getHeaderName(), token.getToken());
    }

    @GetMapping("/session")
    SessionView session(@AuthenticationPrincipal AccountPrincipal actor) {
        return new SessionView(actor.getUsername(), actor.id());
    }

    @PostMapping("/registrations")
    ResponseEntity<RecoveryCode> register(@Valid @RequestBody Registration request, @AuthenticationPrincipal AccountPrincipal actor) {
        if (actor != null) throw conflict("ALREADY_SIGNED_IN", "Sign out before creating another account.");
        String code = registration.register(request.username(), request.password(), request.workspaceName().strip(), request.timeZone().strip());
        return recoveryResponse(HttpStatus.CREATED, code);
    }

    @PostMapping("/invitations/accept")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void accept(@Valid @RequestBody AcceptInvitation request, @AuthenticationPrincipal AccountPrincipal actor) {
        links.acceptInvitation(request.token(), request.password(), actor);
    }

    @PostMapping("/password-resets")
    @ResponseStatus(HttpStatus.ACCEPTED)
    void reset(@Valid @RequestBody ResetRequest request) {
        links.issueReset(AccountLinks.normalizeLogin(request.email())).ifPresent(mail::reset);
    }

    @PostMapping("/password-resets/confirm")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void resetPassword(@Valid @RequestBody ResetConfirmation request, HttpServletRequest servletRequest) {
        links.resetPassword(request.token(), request.password());
        invalidateSession(servletRequest);
    }

    @PostMapping("/account/recovery-code")
    ResponseEntity<RecoveryCode> replaceRecoveryCode(@Valid @RequestBody RecoveryCodeRequest request,
            @AuthenticationPrincipal AccountPrincipal actor) {
        return recoveryResponse(HttpStatus.OK, links.replaceRecoveryCode(actor, request.currentPassword()));
    }

    @PostMapping("/account/recover")
    ResponseEntity<RecoveryCode> recoverUsername(@Valid @RequestBody RecoveryRequest request, HttpServletRequest servletRequest) {
        String code = links.recoverUsername(AccountLinks.normalizeLogin(request.username()), request.code(), request.password());
        invalidateSession(servletRequest);
        return recoveryResponse(HttpStatus.OK, code);
    }

    private static ResponseEntity<RecoveryCode> recoveryResponse(HttpStatus status, String code) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(new RecoveryCode(code));
    }

    private static void invalidateSession(HttpServletRequest servletRequest) {
        HttpSession session = servletRequest.getSession(false);
        if (session != null) {
            session.invalidate();
        }
    }

    record CsrfView(String headerName, String token) {}
    record SessionView(String email, java.util.UUID userId) {}
    record Registration(@NotBlank @Pattern(regexp = AccountRegistration.USERNAME) String username,
            @NotBlank @Size(min = 12, max = 72) String password, @NotBlank @Size(max = 120) String workspaceName,
            @NotBlank @Size(max = 80) String timeZone) {}
    record AcceptInvitation(@NotBlank @Pattern(regexp = LINK_TOKEN) String token, @Size(max = 72) String password) {}
    record ResetRequest(@NotBlank @Email @Size(max = 254) String email) {}
    record ResetConfirmation(@NotBlank @Pattern(regexp = LINK_TOKEN) String token,
            @NotBlank @Size(min = 12, max = 72) String password) {}
    record RecoveryCode(String code) {}
    record RecoveryCodeRequest(@NotBlank @Size(max = 72) String currentPassword) {}
    record RecoveryRequest(@NotBlank @Pattern(regexp = AccountRegistration.USERNAME) String username,
            @NotBlank @Pattern(regexp = LINK_TOKEN) String code, @NotBlank @Size(min = 12, max = 72) String password) {}
}
