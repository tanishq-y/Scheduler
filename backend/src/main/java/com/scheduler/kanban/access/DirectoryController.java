package com.scheduler.kanban.access;

import static com.scheduler.kanban.api.ApiProblem.invalid;

import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccessPolicy.BoardRole;
import com.scheduler.kanban.access.AccessPolicy.MembershipStatus;
import com.scheduler.kanban.access.AccessPolicy.WorkspaceRole;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
class DirectoryController {

    private final Directory directory;
    private final AccountLinks links;
    private final LinkMail mail;

    DirectoryController(Directory directory, AccountLinks links, LinkMail mail) {
        this.directory = directory;
        this.links = links;
        this.mail = mail;
    }

    @GetMapping("/workspaces")
    List<Directory.WorkspaceView> workspaces(@AuthenticationPrincipal AccountPrincipal actor) {
        return directory.workspaces(actor.id());
    }

    @PostMapping("/workspaces")
    @ResponseStatus(HttpStatus.CREATED)
    Directory.WorkspaceView createWorkspace(@AuthenticationPrincipal AccountPrincipal actor,
            @Valid @RequestBody CreateWorkspace request) {
        return directory.createWorkspace(actor.id(), request.id(), request.name().strip(), request.timeZone().strip());
    }

    @GetMapping("/workspaces/{workspace}/boards")
    List<Directory.BoardView> boards(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace) {
        return directory.boards(actor.id(), workspace);
    }

    @PostMapping("/workspaces/{workspace}/boards")
    @ResponseStatus(HttpStatus.CREATED)
    Directory.BoardView createBoard(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @Valid @RequestBody CreateBoard request) {
        return directory.createBoard(actor.id(), workspace, request.title().strip());
    }

    @GetMapping("/workspaces/{workspace}/members")
    List<Directory.WorkspaceMember> workspaceMembers(@AuthenticationPrincipal AccountPrincipal actor,
            @PathVariable UUID workspace) {
        return directory.workspaceMembers(actor.id(), workspace);
    }

    @PatchMapping("/workspaces/{workspace}/members/{member}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void changeWorkspaceMember(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @PathVariable UUID member, @Valid @RequestBody WorkspaceChange request) {
        directory.changeWorkspaceMember(actor.id(), workspace, member, request.role(), request.status(),
                request.expectedRole(), request.expectedStatus());
    }

    @PostMapping("/workspaces/{workspace}/ownership-transfer")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void transferOwnership(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @Valid @RequestBody TransferOwnership request) {
        directory.transferOwnership(actor.id(), workspace, request.userId());
    }

    @PostMapping("/workspaces/{workspace}/invitations")
    @ResponseStatus(HttpStatus.ACCEPTED)
    void invite(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @Valid @RequestBody InvitationRequest request) {
        AccountLinks.Link link = links.issueInvitation(actor.id(), workspace, AccountLinks.normalizeLogin(request.email()),
                request.workspaceRole(), request.boardId(), request.boardRole(), false);
        mail.invitation(link);
    }

    @PostMapping("/workspaces/{workspace}/invitation-links")
    ResponseEntity<InvitationLink> invitationLink(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID workspace,
            @Valid @RequestBody PrivateInvitationRequest request) {
        AccountLinks.Link link = links.issueInvitation(actor.id(), workspace, recipient(request.email(), request.username()),
                request.workspaceRole(), request.boardId(), request.boardRole(), true);
        return ResponseEntity.status(HttpStatus.CREATED).cacheControl(CacheControl.noStore())
                .body(new InvitationLink(link.email(), mail.invitationUrl(link)));
    }

    @GetMapping("/boards/{board}")
    Directory.BoardView board(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return directory.board(actor.id(), board);
    }

    @GetMapping("/boards/{board}/members")
    List<Directory.BoardMember> boardMembers(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board) {
        return directory.boardMembers(actor.id(), board);
    }

    @PostMapping("/boards/{board}/members")
    @ResponseStatus(HttpStatus.CREATED)
    void grantBoardMembership(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board,
            @Valid @RequestBody BoardGrant request) {
        directory.grantBoardMembership(actor.id(), board, recipient(request.email(), request.username()), request.role());
    }

    @PatchMapping("/boards/{board}/members/{member}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void changeBoardMember(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID board,
            @PathVariable UUID member, @Valid @RequestBody BoardChange request) {
        directory.changeBoardMember(actor.id(), board, member, request.role(), request.status(),
                request.expectedRole(), request.expectedStatus());
    }

    private static String recipient(String email, String username) {
        if ((email == null) == (username == null) || email != null && email.isBlank()) {
            throw invalid("INVALID_RECIPIENT", "Enter one email address or Scheduler username.");
        }
        return AccountLinks.normalizeLogin(email == null ? username : email);
    }

    record CreateWorkspace(@NotNull UUID id, @NotBlank @Size(max = 120) String name,
            @NotBlank @Size(max = 80) String timeZone) {}
    record CreateBoard(@NotBlank @Size(max = 120) String title) {}
    record WorkspaceChange(@NotNull WorkspaceRole role, @NotNull MembershipStatus status,
            WorkspaceRole expectedRole, MembershipStatus expectedStatus) {}
    record TransferOwnership(@NotNull UUID userId) {}
    record BoardGrant(@Email @Size(max = 254) String email, @Pattern(regexp = AccountRegistration.USERNAME) String username,
            @NotNull BoardRole role) {}
    record BoardChange(@NotNull BoardRole role, @NotNull MembershipStatus status,
            BoardRole expectedRole, MembershipStatus expectedStatus) {}
    record InvitationRequest(@NotBlank @Email @Size(max = 254) String email,
            WorkspaceRole workspaceRole, UUID boardId, BoardRole boardRole) {}
    record PrivateInvitationRequest(@Email @Size(max = 254) String email,
            @Pattern(regexp = AccountRegistration.USERNAME) String username,
            WorkspaceRole workspaceRole, UUID boardId, BoardRole boardRole) {}
    record InvitationLink(String email, String url) {}
}
