package com.scheduler.kanban;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import javax.sql.DataSource;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistrar;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        useMainMethod = SpringBootTest.UseMainMethod.ALWAYS,
        properties = {"server.servlet.session.cookie.secure=false", "kanban.demo.password=Demo integration password",
                "KANBAN_FILE_CLEANUP_INTERVAL_MS=500", "kanban.auth.sign-in-attempt-limit=80"})
@Import(KanbanRuntimeTest.DatabaseConfiguration.class)
@ActiveProfiles("demo")
class KanbanRuntimeTest {

    private static final String DEMO_PASSWORD = "Demo integration password";
    private static final String INVITED_PASSWORD = "Invited integration password";

    @LocalServerPort
    private int port;

    @Autowired
    private JdbcClient jdbc;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private ObjectMapper json;

    @Autowired
    @Qualifier("mailpit")
    private GenericContainer<?> mailpit;

    @Autowired
    @Qualifier("storage")
    private GenericContainer<?> storage;

    @Test
    void migratesAnEmptyDatabaseAndServesTheFrontendAndReadiness() throws Exception {
        assertThat(jdbc.sql("SELECT to_regclass('public.workspaces') IS NOT NULL")
                .query(Boolean.class)
                .single()).isTrue();

        try (HttpClient client = HttpClient.newHttpClient()) {
            HttpResponse<String> home = get(client, "/");
            assertThat(home.statusCode()).isEqualTo(200);
            assertThat(home.body()).contains("<title>Scheduler</title>", "/assets/");

            HttpResponse<String> readiness = get(client, "/actuator/health/readiness");
            assertThat(readiness.statusCode()).isEqualTo(200);
            assertThat(readiness.body()).contains("\"status\":\"UP\"");
        }
    }

    @Test
    void boardContentStaysPrivateAndDowngradesApplyToExistingSessions() throws Exception {
        UUID engineering = board("Engineering");
        UUID qa = board("QA");
        UUID workspace = workspace("Release Pilot");
        UUID asha = user("asha@example.test");
        String engineeringPath = "/boards/" + engineering;

        try (var engineer = new Browser(); var qaMember = new Browser(); var viewer = new Browser();
                var admin = new Browser(); var owner = new Browser(); var outside = new Browser()) {
            assertThat(engineer.status(engineeringPath)).isEqualTo(401);
            assertThat(engineer.postWithoutCsrf("/session").statusCode()).isEqualTo(403);
            engineer.signIn("asha@example.test", DEMO_PASSWORD);
            qaMember.signIn("ravi@example.test", DEMO_PASSWORD);
            viewer.signIn("meera@example.test", DEMO_PASSWORD);
            admin.signIn("dev@example.test", DEMO_PASSWORD);
            owner.signIn("nila@example.test", DEMO_PASSWORD);
            outside.signIn("ishan@example.test", DEMO_PASSWORD);

            assertThat(engineer.status(engineeringPath)).isEqualTo(200);
            assertThat(qaMember.status("/boards/" + qa)).isEqualTo(200);
            assertThat(engineer.status("/boards/" + qa)).isEqualTo(404);
            assertThat(qaMember.status(engineeringPath)).isEqualTo(404);
            assertThat(outside.status("/workspaces/" + workspace + "/boards")).isEqualTo(404);
            assertThat(engineer.status("/boards/" + new UUID(0, 1))).isEqualTo(404);
            assertThat(viewer.status(engineeringPath)).isEqualTo(200);
            assertThat(viewer.send("POST", engineeringPath + "/members",
                    Map.of("email", "ravi@example.test", "role", "ADMIN")).statusCode()).isEqualTo(403);
            assertThat(admin.status(engineeringPath)).isEqualTo(404);
            assertThat(owner.status(engineeringPath)).isEqualTo(404);
            JsonNode adminBoards = json.readTree(admin.get("/workspaces/" + workspace + "/boards").body());
            assertThat(adminBoards.valueStream().anyMatch(entry -> entry.path("id").asText().equals(engineering.toString())
                    && !entry.path("canRead").asBoolean())).isTrue();

            String membership = "/workspaces/" + workspace + "/members/" + asha;
            var abandon = owner.send("PATCH", membership, Map.of("role", "MEMBER", "status", "SUSPENDED"));
            assertThat(abandon.statusCode()).isEqualTo(409);
            assertThat(json.readTree(abandon.body()).path("code").asText()).isEqualTo("LAST_BOARD_ADMIN");
            assertThat(engineer.send("POST", engineeringPath + "/members",
                    Map.of("email", "ravi@example.test", "role", "ADMIN")).statusCode()).isEqualTo(201);
            assertThat(owner.send("PATCH", membership, Map.of("role", "VIEWER", "status", "ACTIVE")).statusCode()).isEqualTo(204);
            var stale = owner.send("PATCH", membership, Map.of("role", "MEMBER", "status", "SUSPENDED",
                    "expectedRole", "MEMBER", "expectedStatus", "ACTIVE"));
            assertThat(stale.statusCode()).isEqualTo(409);
            assertThat(json.readTree(stale.body()).path("code").asText()).isEqualTo("STALE_MEMBERSHIP");
            assertThat(engineer.status(engineeringPath)).isEqualTo(200);
            assertThat(engineer.status(engineeringPath + "/members")).isEqualTo(403);
            assertThat(owner.send("PATCH", membership, Map.of("role", "MEMBER", "status", "SUSPENDED")).statusCode()).isEqualTo(204);
            assertThat(engineer.status(engineeringPath)).isEqualTo(404);
            assertThat(qaMember.status(engineeringPath + "/members")).isEqualTo(200);
            assertThat(qaMember.send("POST", "/session/logout", null).statusCode()).isEqualTo(204);
            assertThat(qaMember.status(engineeringPath)).isEqualTo(401);
        }
    }

    @Test
    void emailedInvitationIsConsumedOnceAndPasswordResetRevokesBothSessions() throws Exception {
        String email = "invited@example.test";
        String workspace = "/workspaces/" + workspace("Release Pilot");

        try (var admin = new Browser(); var first = new Browser(); var second = new Browser(); var reset = new Browser()) {
            admin.signIn("dev@example.test", DEMO_PASSWORD);
            var created = admin.send("POST", workspace + "/boards", Map.of("title", "Invitation Verification"));
            assertThat(created.statusCode()).isEqualTo(201);
            String board = json.readTree(created.body()).path("id").asText();

            assertThat(admin.send("POST", workspace + "/invitations", Map.of("email", email,
                    "workspaceRole", "MEMBER", "boardId", board, "boardRole", "MEMBER")).statusCode()).isEqualTo(202);
            String invitation = mailedToken(email, "Your Kanban invitation", "invite");
            assertThat(jdbc.sql("SELECT count(*) FROM invitations WHERE token_digest = :token")
                    .param("token", invitation).query(Long.class).single()).isZero();

            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var a = executor.submit(() -> first.send("POST", "/invitations/accept",
                        Map.of("token", invitation, "password", INVITED_PASSWORD)).statusCode());
                var b = executor.submit(() -> second.send("POST", "/invitations/accept",
                        Map.of("token", invitation, "password", INVITED_PASSWORD)).statusCode());
                assertThat(new Integer[] {a.get(15, TimeUnit.SECONDS), b.get(15, TimeUnit.SECONDS)})
                        .containsExactlyInAnyOrder(204, 422);
            }
            first.signIn(email, INVITED_PASSWORD);
            second.signIn(email, INVITED_PASSWORD);
            assertThat(first.status("/boards/" + board)).isEqualTo(200);
            assertThat(first.status("/boards/" + board("QA"))).isEqualTo(404);

            assertThat(reset.send("POST", "/password-resets", Map.of("email", email)).statusCode()).isEqualTo(202);
            String token = mailedToken(email, "Reset your Kanban password", "reset");
            var confirmation = Map.of("token", token, "password", "Updated integration password");
            assertThat(reset.send("POST", "/password-resets/confirm", confirmation).statusCode()).isEqualTo(204);
            assertThat(first.status("/session")).isEqualTo(401);
            assertThat(second.status("/session")).isEqualTo(401);
            assertThat(first.logIn(email, INVITED_PASSWORD).statusCode()).isEqualTo(401);
            first.signIn(email, "Updated integration password");
            assertThat(reset.send("POST", "/password-resets/confirm", confirmation).statusCode()).isEqualTo(422);
            for (int attempt = 0; attempt < 19; attempt++) {
                assertThat(reset.send("POST", "/password-resets", Map.of("email", "unknown@example.test")).statusCode()).isEqualTo(202);
            }
            assertThat(reset.send("POST", "/password-resets", Map.of("email", email)).statusCode()).isEqualTo(429);
        }
    }

    @Test
    void registersUsernameAccountsWithAnIsolatedWorkspaceAndAcceptsUsernameInvites() throws Exception {
        String username = "new-owner-test";
        String teammate = "new-admin-test";
        var registration = Map.of("username", username, "password", INVITED_PASSWORD,
                "workspaceName", "New owner workspace", "timeZone", "UTC");
        try (var owner = new Browser(); var admin = new Browser(); var guest = new Browser(); var priorSession = new Browser()) {
            assertThat(owner.postWithoutCsrf("/registrations").statusCode()).isEqualTo(403);
            assertThat(owner.send("POST", "/registrations", Map.of("username", "existing@example.test", "password", INVITED_PASSWORD,
                    "workspaceName", "Untouched workspace", "timeZone", "UTC")).statusCode()).isEqualTo(422);
            assertThat(owner.send("POST", "/registrations", Map.of("username", username, "password", INVITED_PASSWORD,
                    "workspaceName", "Untouched workspace", "timeZone", "Bad/Zone")).statusCode()).isEqualTo(422);
            var registered = owner.send("POST", "/registrations", registration);
            assertThat(registered.statusCode()).isEqualTo(201);
            assertThat(registered.headers().firstValue("Cache-Control")).hasValue("no-store");
            String originalCode = json.readTree(registered.body()).path("code").asText();
            assertThat(originalCode).matches("[A-Za-z0-9_-]{43}");
            String storedCode = jdbc.sql("SELECT recovery_code_digest FROM users WHERE email_normalized = :username")
                    .param("username", username).query(String.class).single();
            assertThat(storedCode).matches("[a-f0-9]{64}").isNotEqualTo(originalCode);
            assertThat(owner.send("POST", "/registrations", Map.of("username", "NEW-OWNER-TEST", "password", DEMO_PASSWORD,
                    "workspaceName", "Different workspace", "timeZone", "UTC")).statusCode()).isEqualTo(409);
            assertThat(admin.send("POST", "/registrations", Map.of("username", teammate, "password", INVITED_PASSWORD,
                    "workspaceName", "New admin home workspace", "timeZone", "UTC")).statusCode()).isEqualTo(201);
            assertThat(guest.send("POST", "/registrations", registration).statusCode()).isEqualTo(429);

            owner.signIn("New-Owner-Test", INVITED_PASSWORD);
            var ownerWorkspaces = json.readTree(owner.get("/workspaces").body());
            assertThat(ownerWorkspaces.size()).isEqualTo(1);
            assertThat(ownerWorkspaces.path(0).path("role").asText()).isEqualTo("OWNER");
            assertThat(ownerWorkspaces.path(0).path("name").asText()).isEqualTo("New owner workspace");
            assertThat(owner.status("/boards/" + board("Engineering"))).isEqualTo(404);
            String workspace = "/workspaces/" + ownerWorkspaces.path(0).path("id").asText();
            String board = createdId(owner, workspace + "/boards", Map.of("title", "Public signup isolation board"));
            var boardOnly = owner.send("POST", workspace + "/invitations", Map.of("email", "nonmember@example.test",
                    "boardId", board, "boardRole", "VIEWER"));
            assertThat(boardOnly.statusCode()).isEqualTo(422);
            assertThat(json.readTree(boardOnly.body()).path("code").asText()).isEqualTo("WORKSPACE_MEMBER_REQUIRED");
            assertThat(owner.send("POST", workspace + "/invitation-links", Map.of("username", "missing-account-test",
                    "workspaceRole", "ADMIN")).statusCode()).isEqualTo(422);
            var invitation = owner.send("POST", workspace + "/invitation-links", Map.of("username", teammate, "workspaceRole", "ADMIN"));
            assertThat(invitation.statusCode()).isEqualTo(201);
            var url = URI.create(json.readTree(invitation.body()).path("url").asText());
            var acceptance = Map.of("token", url.getFragment().substring("token=".length()), "password", DEMO_PASSWORD);
            assertThat(guest.send("POST", "/invitations/accept", acceptance).statusCode()).isEqualTo(401);
            assertThat(owner.send("POST", "/invitations/accept", acceptance).statusCode()).isEqualTo(403);
            admin.signIn(teammate, INVITED_PASSWORD);
            assertThat(admin.send("POST", "/invitations/accept", acceptance).statusCode()).isEqualTo(204);
            assertThat(admin.status(workspace + "/members")).isEqualTo(200);
            assertThat(admin.status("/boards/" + board)).isEqualTo(404);
            assertThat(owner.send("POST", "/boards/" + board + "/members", Map.of("username", teammate, "role", "VIEWER"))
                    .statusCode()).isEqualTo(201);
            assertThat(admin.status("/boards/" + board)).isEqualTo(200);

            priorSession.signIn(username, INVITED_PASSWORD);
            assertThat(guest.send("POST", "/account/recovery-code", Map.of("currentPassword", INVITED_PASSWORD)).statusCode()).isEqualTo(401);
            assertThat(owner.send("POST", "/account/recovery-code", Map.of("currentPassword", DEMO_PASSWORD)).statusCode()).isEqualTo(422);
            var rotated = owner.send("POST", "/account/recovery-code", Map.of("currentPassword", INVITED_PASSWORD));
            assertThat(rotated.statusCode()).isEqualTo(200);
            assertThat(rotated.headers().firstValue("Cache-Control")).hasValue("no-store");
            String activeCode = json.readTree(rotated.body()).path("code").asText();
            assertThat(activeCode).matches("[A-Za-z0-9_-]{43}").isNotEqualTo(originalCode);
            assertThat(guest.send("POST", "/account/recover", Map.of("username", username, "code", originalCode,
                    "password", DEMO_PASSWORD)).statusCode()).isEqualTo(422);
            assertThat(guest.send("POST", "/account/recover", Map.of("username", teammate, "code", activeCode,
                    "password", DEMO_PASSWORD)).statusCode()).isEqualTo(422);

            var recovery = Map.of("username", username, "code", activeCode, "password", DEMO_PASSWORD);
            try (var executor = Executors.newVirtualThreadPerTaskExecutor(); var second = new Browser()) {
                var a = executor.submit(() -> guest.send("POST", "/account/recover", recovery));
                var b = executor.submit(() -> second.send("POST", "/account/recover", recovery));
                var responses = List.of(a.get(15, TimeUnit.SECONDS), b.get(15, TimeUnit.SECONDS));
                assertThat(responses).extracting(HttpResponse::statusCode).containsExactlyInAnyOrder(200, 422);
                var recovered = responses.stream().filter(response -> response.statusCode() == 200).findFirst().orElseThrow();
                assertThat(recovered.headers().firstValue("Cache-Control")).hasValue("no-store");
                assertThat(json.readTree(recovered.body()).path("code").asText()).matches("[A-Za-z0-9_-]{43}").isNotEqualTo(activeCode);
            }
            assertThat(owner.status("/session")).isEqualTo(401);
            assertThat(priorSession.status("/session")).isEqualTo(401);
            assertThat(owner.logIn(username, INVITED_PASSWORD).statusCode()).isEqualTo(401);
            owner.signIn(username, DEMO_PASSWORD);
            assertThat(owner.status(workspace + "/members")).isEqualTo(200);
            assertThat(admin.status("/session")).isEqualTo(200);
        }
    }

    @Test
    void createsIsolatedWorkspacesAndOnboardsAnAdminWithoutEmail() throws Exception {
        String workspaceId = UUID.randomUUID().toString();
        String workspace = "/workspaces/" + workspaceId;
        String email = "new-workspace-admin@example.test";
        var creation = Map.of("id", workspaceId, "name", "Onboarding integration", "timeZone", "UTC");
        try (var owner = new Browser(); var outsider = new Browser(); var invitee = new Browser()) {
            owner.signIn("nila@example.test", DEMO_PASSWORD);
            outsider.signIn("meera@example.test", DEMO_PASSWORD);
            assertThat(outsider.send("POST", "/workspaces", creation).statusCode()).isEqualTo(403);
            var created = owner.send("POST", "/workspaces", creation);
            assertThat(created.statusCode()).isEqualTo(201);
            assertThat(json.readTree(created.body()).path("role").asText()).isEqualTo("OWNER");
            assertThat(owner.send("POST", "/workspaces", creation).body()).isEqualTo(created.body());
            assertThat(owner.send("POST", "/workspaces", Map.of("id", workspaceId, "name", "Changed name",
                    "timeZone", "UTC")).statusCode()).isEqualTo(409);
            assertThat(outsider.status(workspace + "/boards")).isEqualTo(404);
            assertThat(owner.get(workspace + "/boards").body()).isEqualTo("[]");
            String board = createdId(owner, workspace + "/boards", Map.of("title", "Private onboarding board"));

            var grant = Map.of("email", email, "workspaceRole", "ADMIN");
            assertThat(outsider.send("POST", "/workspaces/" + workspace("Release Pilot") + "/invitation-links", grant)
                    .statusCode()).isEqualTo(403);
            var link = owner.send("POST", workspace + "/invitation-links", grant);
            assertThat(link.statusCode()).isEqualTo(201);
            assertThat(link.headers().firstValue("Cache-Control")).hasValue("no-store");
            URI url = URI.create(json.readTree(link.body()).path("url").asText());
            assertThat(url.getRawQuery()).isEqualTo("view=invite");
            assertThat(url.getFragment()).startsWith("token=");
            var acceptance = Map.of("token", url.getFragment().substring("token=".length()), "password", INVITED_PASSWORD);
            assertThat(invitee.send("POST", "/invitations/accept", acceptance).statusCode()).isEqualTo(204);
            assertThat(invitee.send("POST", "/invitations/accept", acceptance).statusCode()).isEqualTo(422);
            invitee.signIn(email, INVITED_PASSWORD);
            var workspaces = json.readTree(invitee.get("/workspaces").body());
            assertThat(workspaces.size()).isEqualTo(1);
            assertThat(workspaces.path(0).path("id").asText()).isEqualTo(workspaceId);
            assertThat(workspaces.path(0).path("role").asText()).isEqualTo("ADMIN");
            assertThat(invitee.status(workspace + "/members")).isEqualTo(200);
            assertThat(invitee.status("/boards/" + board)).isEqualTo(404);
            assertThat(invitee.send("POST", "/workspaces", creation).statusCode()).isEqualTo(403);
            assertThat(invitee.send("POST", workspace + "/invitation-links", grant).statusCode()).isEqualTo(403);
        }
    }

    @Test
    void expiredInvitationReturnsAnActionableError() throws Exception {
        String email = "expired@example.test";
        try (var admin = new Browser(); var visitor = new Browser()) {
            admin.signIn("dev@example.test", DEMO_PASSWORD);
            assertThat(admin.send("POST", "/workspaces/" + workspace("Release Pilot") + "/invitations",
                    Map.of("email", email, "workspaceRole", "VIEWER")).statusCode()).isEqualTo(202);
            String token = mailedToken(email, "Your Kanban invitation", "invite");
            jdbc.sql("UPDATE invitations SET expires_at = clock_timestamp() WHERE email_normalized = :email")
                    .param("email", email).update();
            var response = visitor.send("POST", "/invitations/accept", Map.of("token", token, "password", INVITED_PASSWORD));
            assertThat(response.statusCode()).isEqualTo(422);
            assertThat(json.readTree(response.body()).path("code").asText()).isEqualTo("LINK_UNAVAILABLE");
        }
    }

    @Test
    void ordersCardsAndKeepsBoardChangesScopedAndAtomic() throws Exception {
        String workspacePath = "/workspaces/" + workspace("Release Pilot");
        try (var admin = new Browser(); var teammate = new Browser(); var viewer = new Browser()) {
            admin.signIn("dev@example.test", DEMO_PASSWORD);
            teammate.signIn("ravi@example.test", DEMO_PASSWORD);
            viewer.signIn("meera@example.test", DEMO_PASSWORD);
            String board = createdId(admin, workspacePath + "/boards", Map.of("title", "Release Kanban"));
            String neighborBoard = createdId(admin, workspacePath + "/boards", Map.of("title", "Second Kanban"));
            String boardPath = "/boards/" + board;
            String kanban = boardPath + "/kanban";
            var initial = json.readTree(admin.get(kanban).body());
            assertThat(initial.path("columns").valueStream().map(column -> column.path("category").asText()).toList())
                    .containsExactly("TODO", "ACTIVE", "DONE");
            assertThat(teammate.status(kanban)).isEqualTo(404);
            assertThat(admin.send("POST", boardPath + "/members",
                    Map.of("email", "ravi@example.test", "role", "MEMBER")).statusCode()).isEqualTo(201);
            assertThat(admin.send("POST", boardPath + "/members",
                    Map.of("email", "meera@example.test", "role", "MEMBER")).statusCode()).isEqualTo(201);

            assertThat(admin.send("PATCH", boardPath, Map.of("title", "Release Work", "expectedVersion", 0)).statusCode())
                    .isEqualTo(204);
            assertThat(admin.send("POST", "/boards/" + neighborBoard + "/reorder",
                    Map.of("beforeId", board, "expectedVersion", 0)).statusCode()).isEqualTo(204);
            assertThat(json.readTree(admin.get(workspacePath + "/boards").body()).valueStream()
                    .map(node -> node.path("id").asText()).filter(id -> id.equals(board) || id.equals(neighborBoard)).toList())
                    .containsExactly(neighborBoard, board);

            String todo = initial.path("columns").path(0).path("id").asText();
            String active = initial.path("columns").path(1).path("id").asText();
            String done = initial.path("columns").path(2).path("id").asText();
            String extra = createdId(admin, boardPath + "/columns", Map.of("title", "Review Queue", "category", "ACTIVE"));
            String extraPath = boardPath + "/columns/" + extra;
            assertThat(admin.send("PATCH", extraPath, Map.of("title", "Review", "expectedVersion", 0)).statusCode()).isEqualTo(204);
            assertThat(admin.send("POST", extraPath + "/reorder", Map.of("beforeId", done, "expectedVersion", 1)).statusCode())
                    .isEqualTo(204);
            assertThat(admin.send("POST", extraPath + "/archive", Map.of("expectedVersion", 2)).statusCode()).isEqualTo(204);

            String label = createdId(admin, boardPath + "/labels", Map.of("name", "Release"));
            String foreignLabel = createdId(teammate, "/boards/" + board("QA") + "/labels", Map.of("name", "Private QA"));
            String assignee = user("ravi@example.test").toString();
            String cards = boardPath + "/columns/" + todo + "/cards";
            var input = Map.of("title", "Review API contract", "description", "Confirm the acceptance checks.",
                    "assigneeId", assignee, "priority", "HIGH", "dueDate", "2027-01-15", "labelIds", List.of(label));
            var foreignAssignment = Map.of("title", "Cross-board assignment", "description", "", "priority", "NORMAL",
                    "assigneeId", user("ishan@example.test").toString(), "labelIds", List.of());
            var foreignLabelInput = Map.of("title", "Cross-board label", "description", "", "priority", "NORMAL",
                    "labelIds", List.of(foreignLabel));
            assertThat(admin.send("POST", cards, foreignAssignment).statusCode()).isEqualTo(422);
            assertThat(admin.send("POST", cards, foreignLabelInput).statusCode()).isEqualTo(422);
            assertThat(viewer.send("POST", cards, input).statusCode()).isEqualTo(403);
            assertThat(viewer.status(kanban)).isEqualTo(200);
            String first = createdId(admin, cards, input);
            String second = createdId(teammate, cards, Map.of("title", "Draft release notes", "description", "",
                    "priority", "NORMAL", "labelIds", List.of()));
            String firstPath = "/cards/" + first;
            String secondPath = "/cards/" + second;
            assertThat(json.readTree(admin.get(kanban + "?q=api&status=TODO&assignee=" + assignee
                    + "&label=" + label + "&dueBefore=2027-01-15").body()).path("cards").valueStream()
                    .map(node -> node.path("id").asText()).toList()).containsExactly(first);
            assertThat(admin.send("POST", boardPath + "/columns/" + todo + "/archive",
                    Map.of("expectedVersion", 0)).statusCode()).isEqualTo(409);
            assertThat(admin.send("POST", firstPath + "/move", Map.of("columnId", extra, "expectedVersion", 0)).statusCode())
                    .isEqualTo(404);
            assertThat(admin.send("POST", firstPath + "/move", Map.of("columnId", active, "beforeId", second,
                    "expectedVersion", 0)).statusCode()).isEqualTo(409);
            assertThat(json.readTree(admin.get(firstPath + "/activity").body()).path("items").size()).isEqualTo(1);

            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var a = executor.submit(() -> admin.send("POST", firstPath + "/move",
                        Map.of("columnId", active, "expectedVersion", 0)).statusCode());
                var b = executor.submit(() -> teammate.send("POST", firstPath + "/move",
                        Map.of("columnId", done, "expectedVersion", 0)).statusCode());
                assertThat(new Integer[] {a.get(15, TimeUnit.SECONDS), b.get(15, TimeUnit.SECONDS)})
                        .containsExactlyInAnyOrder(204, 409);
            }
            var moved = json.readTree(admin.get(firstPath).body());
            String target = moved.path("columnId").asText();
            assertThat(target).isIn(active, done);
            assertThat(moved.path("position").asInt()).isZero();
            var remaining = json.readTree(teammate.get(secondPath).body());
            assertThat(teammate.send("POST", secondPath + "/move", Map.of("columnId", target, "beforeId", first,
                    "expectedVersion", remaining.path("version").asLong())).statusCode()).isEqualTo(204);
            var reloaded = json.readTree(admin.get(kanban).body()).path("cards");
            assertThat(reloaded.valueStream().map(node -> node.path("id").asText()).toList()).containsExactly(second, first);
            assertThat(reloaded.valueStream().map(node -> node.path("position").asInt()).toList()).containsExactly(0, 1);

            var update = new HashMap<String, Object>(input);
            update.put("expectedVersion", 0);
            assertThat(admin.send("PATCH", firstPath, update).statusCode()).isEqualTo(409);
            update.put("expectedVersion", json.readTree(admin.get(firstPath).body()).path("version").asLong());
            update.put("title", "Verify API contract");
            assertThat(admin.send("PATCH", firstPath, update).statusCode()).isEqualTo(200);

            assertThat(viewer.send("POST", firstPath + "/comments", Map.of("body", "Read-only")).statusCode()).isEqualTo(403);
            for (int index = 1; index <= 26; index++) {
                assertThat(teammate.send("POST", firstPath + "/comments", Map.of("body", "Review note " + index)).statusCode())
                        .isEqualTo(201);
            }
            var firstPage = json.readTree(viewer.get(firstPath + "/comments").body());
            assertThat(firstPage.path("items").size()).isEqualTo(25);
            var cursor = firstPage.path("next");
            String next = "?beforeAt=" + URLEncoder.encode(cursor.path("beforeAt").asText(), StandardCharsets.UTF_8)
                    + "&beforeId=" + cursor.path("beforeId").asText();
            var older = json.readTree(viewer.get(firstPath + "/comments" + next).body()).path("items");
            assertThat(older.size()).isEqualTo(1);
            assertThat(older.path(0).path("body").asText()).isEqualTo("Review note 1");
            assertThat(viewer.get(firstPath + "/activity").statusCode()).isEqualTo(200);
            assertThat(admin.get(boardPath + "/activity").statusCode()).isEqualTo(200);

            long archivedVersion = json.readTree(admin.get(firstPath).body()).path("version").asLong();
            assertThat(admin.send("POST", firstPath + "/archive", Map.of("expectedVersion", archivedVersion)).statusCode())
                    .isEqualTo(204);
            assertThat(json.readTree(admin.get(kanban).body()).path("cards").valueStream()
                    .map(node -> node.path("id").asText()).toList()).containsExactly(second);
            long boardVersion = json.readTree(admin.get(kanban).body()).path("board").path("version").asLong();
            assertThat(admin.send("POST", boardPath + "/archive", Map.of("expectedVersion", boardVersion)).statusCode())
                    .isEqualTo(204);
            assertThat(viewer.status(firstPath)).isEqualTo(404);
        }
    }

    @Test
    void upgradesExistingWeekTwoBoardsWithTheirMembershipsAndDefaultColumns() {
        Flyway.configure().dataSource(dataSource).schemas("week3_upgrade").defaultSchema("week3_upgrade")
                .target("3").load().migrate();
        UUID workspace = UUID.randomUUID();
        UUID actor = UUID.randomUUID();
        UUID board = UUID.randomUUID();
        jdbc.sql("INSERT INTO week3_upgrade.workspaces (id, name, time_zone) VALUES (:id, 'Existing Workspace', 'UTC')")
                .param("id", workspace).update();
        jdbc.sql("INSERT INTO week3_upgrade.users (id, email_normalized, password_hash) VALUES (:id, 'existing@example.test', 'fixture')")
                .param("id", actor).update();
        jdbc.sql("INSERT INTO week3_upgrade.workspace_memberships (workspace_id, user_id, role) VALUES (:workspace, :actor, 'OWNER')")
                .param("workspace", workspace).param("actor", actor).update();
        jdbc.sql("INSERT INTO week3_upgrade.boards (id, workspace_id, title) VALUES (:board, :workspace, 'Existing Board')")
                .param("board", board).param("workspace", workspace).update();
        jdbc.sql("""
                INSERT INTO week3_upgrade.board_memberships (board_id, workspace_id, user_id, role)
                VALUES (:board, :workspace, :actor, 'ADMIN')
                """).param("board", board).param("workspace", workspace).param("actor", actor).update();

        Flyway.configure().dataSource(dataSource).schemas("week3_upgrade").defaultSchema("week3_upgrade").load().migrate();
        assertThat(jdbc.sql("SELECT title FROM week3_upgrade.boards WHERE id = :board AND position = 0")
                .param("board", board).query(String.class).single()).isEqualTo("Existing Board");
        assertThat(jdbc.sql("SELECT role FROM week3_upgrade.board_memberships WHERE board_id = :board AND user_id = :actor")
                .param("board", board).param("actor", actor).query(String.class).single()).isEqualTo("ADMIN");
        assertThat(jdbc.sql("SELECT category FROM week3_upgrade.board_columns WHERE board_id = :board ORDER BY position")
                .param("board", board).query(String.class).list()).containsExactly("TODO", "ACTIVE", "DONE");
    }

    @Test
    void privateHandoffsCommitDeadlinesAndRecoverParticipantsWithoutSharingBoardContent() throws Exception {
        String workspace = "/workspaces/" + workspace("Release Pilot");
        String routes = workspace + "/handoff-routes";
        UUID ravi = user("ravi@example.test");
        UUID nila = user("nila@example.test");
        String friday = "2027-01-15T11:30:00Z";
        String monday = "2027-01-18T11:30:00Z";

        try (var engineering = new Browser(); var qa = new Browser(); var recovery = new Browser()) {
            engineering.signIn("dev@example.test", DEMO_PASSWORD);
            qa.signIn("ravi@example.test", DEMO_PASSWORD);
            recovery.signIn("nila@example.test", DEMO_PASSWORD);
            String source = createdId(engineering, workspace + "/boards", Map.of("title", "Private engineering workflow"));
            String target = createdId(engineering, workspace + "/boards", Map.of("title", "Private QA workflow"));
            String sourcePath = "/boards/" + source;
            String targetPath = "/boards/" + target;
            grant(engineering, sourcePath, "nila@example.test", "ADMIN");
            grant(engineering, targetPath, "ravi@example.test", "MEMBER");
            grant(engineering, targetPath, "nila@example.test", "MEMBER");
            assertThat(qa.status(routes)).isEqualTo(403);
            assertThat(engineering.status(routes + "/candidates?boardId=" + target)).isEqualTo(200);
            var foreignRoute = engineering.send("POST", routes, Map.of("sourceBoardId", source,
                    "targetBoardId", board("Independent Board"), "alias", "Foreign", "coordinatorId", ravi));
            assertThat(foreignRoute.statusCode()).isEqualTo(422);
            String route = createdId(engineering, routes, Map.of("sourceBoardId", source, "targetBoardId", target,
                    "alias", "QA evidence", "coordinatorId", ravi));
            assertThat(engineering.get(sourcePath + "/handoff-routes").body()).contains("QA evidence")
                    .doesNotContain(target, "ravi@example.test", "Private QA workflow");
            assertThat(read(engineering, routes).valueStream().filter(item -> item.path("id").asText().equals(route))
                    .findFirst().orElseThrow().path("activeCoordinatorEmail").asText()).isEqualTo("ravi@example.test");

            String column = read(engineering, sourcePath + "/kanban").path("columns").path(0).path("id").asText();
            String privateCard = createdId(engineering, sourcePath + "/columns/" + column + "/cards",
                    Map.of("title", "Internal release checklist", "description", "", "priority", "NORMAL", "labelIds", List.of()));
            assertThat(engineering.send("POST", "/cards/" + privateCard + "/comments",
                    Map.of("body", "Internal-only build notes")).statusCode()).isEqualTo(201);

            String draft = createdId(engineering, sourcePath + "/handoff-drafts", Map.of("routeId", route,
                    "title", "Review request", "brief", "Please attach a QA report when ready.", "deadline", friday,
                    "timeZone", "Asia/Kolkata", "reason", "Release preparation"));
            String handoff = "/handoffs/" + draft;
            assertThat(qa.status("/handoff-drafts/" + draft)).isEqualTo(404);
            assertThat(qa.status(handoff)).isEqualTo(404);
            assertThat(read(qa, workspace + "/handoffs").path("items").size()).isZero();
            assertThat(engineering.send("PATCH", "/handoff-drafts/" + draft, Map.of("title", "Release evidence",
                    "brief", "Share the QA summary and known regressions.", "deadline", friday,
                    "timeZone", "Asia/Kolkata", "reason", "Release preparation", "expectedVersion", 0)).statusCode()).isEqualTo(200);
            assertThat(read(engineering, "/handoff-drafts/" + draft).path("brief").asText())
                    .isEqualTo("Share the QA summary and known regressions.");

            var headers = Map.of("Idempotency-Key", UUID.randomUUID().toString());
            var publication = publication(engineering, draft, null, List.of());
            var published = engineering.send("POST", handoff + "/publish", publication, headers);
            assertThat(published.statusCode()).isEqualTo(200);
            assertThat(engineering.send("POST", handoff + "/publish", publication, headers).body())
                    .isEqualTo(published.body());
            assertThat(engineering.send("POST", handoff + "/publish", Map.of("expectedVersion", 0), headers).statusCode()).isEqualTo(409);
            assertThat(jdbc.sql("SELECT count(*) FROM deadline_proposals WHERE handoff_id = :handoff")
                    .param("handoff", UUID.fromString(draft)).query(Integer.class).single()).isEqualTo(1);
            assertThat(qa.get(handoff).body()).contains("Share the QA summary and known regressions.")
                    .doesNotContain(source, target, privateCard, "Internal release checklist", "Internal-only build notes", "routeId");
            assertThat(qa.status(sourcePath + "/kanban")).isEqualTo(404);
            assertThat(qa.status("/cards/" + privateCard)).isEqualTo(404);
            assertThat(qa.status("/cards/" + privateCard + "/comments")).isEqualTo(404);
            assertThat(recovery.status(handoff)).isEqualTo(404);
            assertThat(recovery.get(sourcePath + "/handoff-participants").body()).contains(draft)
                    .doesNotContain("Share the QA", target, "ravi@example.test", privateCard);
            assertThat(read(qa, workspace + "/handoffs").path("items").path(0).path("id").asText()).isEqualTo(draft);
            String inbox = workspace + "/handoffs?group=";
            var qaAction = read(qa, inbox + "NEEDS_YOU").path("items").path(0);
            assertThat(qaAction.path("id").asText()).isEqualTo(draft);
            assertThat(qaAction.path("nextActor").asText()).isEqualTo("ravi@example.test");
            assertThat(qaAction.path("proposedTimeZone").asText()).isEqualTo("Asia/Kolkata");
            assertThat(read(engineering, inbox + "WAITING").path("items").path(0).path("id").asText()).isEqualTo(draft);
            assertThat(read(qa, inbox + "WAITING").path("items").size()).isZero();

            String initial = read(qa, handoff).path("pending").path("id").asText();
            assertThat(decide(engineering, initial, "accept")).isEqualTo(403);
            assertThat(decide(qa, initial, "decline")).isEqualTo(204);
            assertThat(read(qa, handoff).path("committed").isNull()).isTrue();
            assertThat(propose(qa, handoff, friday, version(qa, handoff))).isEqualTo(204);
            String fridayProposal = read(qa, handoff).path("pending").path("id").asText();
            assertThat(decide(engineering, fridayProposal, "accept")).isEqualTo(204);
            assertThat(read(qa, handoff).path("status").asText()).isEqualTo("IN_PROGRESS");
            assertThat(propose(qa, handoff, monday, version(qa, handoff))).isEqualTo(204);
            var bothTasks = read(qa, inbox + "NEEDS_YOU").path("items").path(0);
            assertThat(bothTasks.path("yourEvidenceAction").asBoolean()).isTrue();
            assertThat(bothTasks.path("yourDeadlineAction").asBoolean()).isFalse();
            assertThat(bothTasks.path("deadlineActor").asText()).isEqualTo("dev@example.test");

            assertThat(propose(engineering, handoff, "2027-01-16T11:30:00Z", version(engineering, handoff))).isEqualTo(204);
            String stale = read(qa, handoff).path("pending").path("id").asText();
            long raceVersion = version(qa, handoff);
            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var a = executor.submit(() -> propose(engineering, handoff, monday, raceVersion));
                var b = executor.submit(() -> propose(qa, handoff, "2027-01-19T11:30:00Z", raceVersion));
                assertThat(new Integer[] {a.get(15, TimeUnit.SECONDS), b.get(15, TimeUnit.SECONDS)})
                        .containsExactlyInAnyOrder(204, 409);
            }
            assertThat(decide(qa, stale, "accept")).isEqualTo(409);
            assertThat(propose(qa, handoff, monday, version(qa, handoff))).isEqualTo(204);
            var change = read(engineering, handoff);
            assertThat(change.path("committed").path("deadline").asText()).isEqualTo(friday);
            assertThat(change.path("pending").path("deadline").asText()).isEqualTo(monday);
            String mondayProposal = change.path("pending").path("id").asText();
            assertThat(decide(qa, mondayProposal, "accept")).isEqualTo(403);
            assertThat(decide(engineering, mondayProposal, "accept")).isEqualTo(204);
            assertThat(read(qa, handoff).path("committed").path("deadline").asText()).isEqualTo(monday);
            var messageCommand = commandKey();
            var message = Map.of("body", "The scoped QA summary will follow.");
            assertThat(qa.send("POST", handoff + "/messages", message, messageCommand).statusCode()).isEqualTo(204);
            assertThat(qa.send("POST", handoff + "/messages", message, messageCommand).statusCode()).isEqualTo(204);
            assertThat(qa.send("POST", handoff + "/messages", Map.of("body", "Different content"), messageCommand).statusCode()).isEqualTo(409);
            assertThat(countFor("handoff_messages", handoff)).isEqualTo(1);
            assertThat(engineering.get(handoff + "/history").body()).contains("The scoped QA summary will follow.")
                    .doesNotContain("Internal-only build notes", source, target, privateCard);
            assertThat(recovery.status(handoff + "/history")).isEqualTo(404);

            String another = createdId(engineering, sourcePath + "/handoff-drafts", Map.of("routeId", route,
                    "title", "Next release", "brief", "A second request.", "deadline", friday, "timeZone", "Asia/Kolkata", "reason", ""));
            assertThat(propose(qa, handoff, "2027-01-20T11:30:00Z", version(qa, handoff))).isEqualTo(204);
            String selfProposal = read(qa, handoff).path("pending").path("id").asText();
            assertThat(engineering.send("PATCH", targetPath + "/members/" + ravi,
                    Map.of("role", "MEMBER", "status", "SUSPENDED")).statusCode()).isEqualTo(204);
            assertThat(qa.status(handoff)).isEqualTo(404);
            assertThat(qa.status(handoff + "/history")).isEqualTo(404);
            assertThat(read(qa, workspace + "/handoffs").path("items").size()).isZero();
            assertThat(read(qa, inbox + "WAITING").path("items").size()).isZero();
            assertThat(read(engineering, routes).valueStream().filter(item -> item.path("id").asText().equals(route))
                    .findFirst().orElseThrow().path("activeCoordinatorEmail").isNull()).isTrue();
            var unavailable = engineering.send("POST", "/handoffs/" + another + "/publish", publication(engineering, another, null, List.of()),
                    Map.of("Idempotency-Key", UUID.randomUUID().toString()));
            assertThat(unavailable.statusCode()).isEqualTo(409);
            assertThat(json.readTree(unavailable.body()).path("code").asText()).isEqualTo("ROUTE_UNAVAILABLE");
            assertThat(read(engineering, "/handoff-drafts/" + another).path("version").asLong()).isZero();
            assertThat(engineering.send("PATCH", targetPath + "/handoff-participants/" + draft,
                    Map.of("userId", nila, "expectedVersion", version(engineering, handoff))).statusCode()).isEqualTo(204);
            grant(engineering, sourcePath, "ravi@example.test", "MEMBER");
            assertThat(engineering.send("PATCH", sourcePath + "/handoff-participants/" + draft,
                    Map.of("userId", ravi, "expectedVersion", version(engineering, handoff))).statusCode()).isEqualTo(204);
            assertThat(engineering.status(handoff)).isEqualTo(404);
            assertThat(engineering.send("POST", handoff + "/publish", Map.of("expectedVersion", 1), headers).statusCode()).isEqualTo(404);
            assertThat(read(qa, handoff).path("canDecide").asBoolean()).isFalse();
            assertThat(decide(qa, selfProposal, "accept")).isEqualTo(403);
            assertThat(qa.send("POST", handoff + "/cancel", Map.of("reason", "Release moved to another cycle",
                    "expectedVersion", version(qa, handoff))).statusCode()).isEqualTo(204);
            assertThat(read(recovery, handoff).path("status").asText()).isEqualTo("CANCELLED");
            assertThat(read(recovery, inbox + "CLOSED").path("items").path(0).path("id").asText()).isEqualTo(draft);
            assertThat(read(recovery, handoff).path("pending").isNull()).isTrue();
            assertThat(recovery.get(handoff + "/history").body()).contains("Release moved to another cycle", "ravi@example.test");
            assertThat(engineering.send("PATCH", routes + "/" + route, Map.of("alias", "QA evidence", "enabled", false,
                    "expectedVersion", 0, "coordinatorId", ravi)).statusCode()).isEqualTo(200);
            assertThat(engineering.get(sourcePath + "/handoff-routes").body()).isEqualTo("[]");
        }
    }

    @Test
    void validatesAndSharesOnlyExplicitCopiesAndApprovesTheCurrentEvidence() throws Exception {
        try (Browser admin = new Browser(); Browser engineer = new Browser(); Browser qa = new Browser(); Browser viewer = new Browser()) {
            var fixture = weekFive(admin, engineer, qa, "Files");
            viewer.signIn("meera@example.test", DEMO_PASSWORD);
            grant(admin, fixture.source(), "meera@example.test", "MEMBER");
            String card = releaseCard(engineer, fixture);
            String upload = card + "/attachments";
            byte[] pdf = syntheticPdf("Private release notes");
            assertThat(engineer.upload(upload, "bad.pdf", "application/pdf", "not a PDF".getBytes(StandardCharsets.UTF_8), true)
                    .statusCode()).isEqualTo(422);
            assertThat(engineer.upload(upload, "large.pdf", "application/pdf", new byte[10 * 1024 * 1024 + 1], true)
                    .statusCode()).isEqualTo(413);
            assertThat(engineer.upload(upload, "interrupted.pdf", "application/pdf", pdf, false).statusCode()).isEqualTo(400);
            assertThat(read(engineer, upload).size()).isZero();
            String privateFile = uploaded(engineer, upload, "release.pdf", pdf);
            assertThat(qa.status("/files/" + privateFile)).isEqualTo(404);
            assertThat(engineer.get("/files/" + privateFile).body()).isEqualTo(new String(pdf, StandardCharsets.UTF_8));

            // PostgreSQL holds the reference. An unsigned request to the object store must be denied.
            String objectKey = jdbc.sql("SELECT object_key FROM files WHERE id = :id")
                    .param("id", UUID.fromString(privateFile)).query(String.class).single();
            var unsigned = HttpRequest.newBuilder(URI.create("http://" + storage.getHost() + ":" + storage.getMappedPort(9000)
                    + "/kanban-files/" + objectKey)).build();
            try (var client = HttpClient.newHttpClient()) {
                assertThat(client.send(unsigned, HttpResponse.BodyHandlers.discarding()).statusCode()).isEqualTo(403);
            }

            String draft = newDraft(engineer, fixture, "Explicit copy");
            String preview = "/handoff-drafts/" + draft + "/attachments";
            String copy = createdId(engineer, preview, Map.of("fileId", privateFile));
            assertThat(copy).isNotEqualTo(privateFile);
            assertThat(qa.status("/files/" + copy)).isEqualTo(404);
            assertThat(qa.status(preview)).isEqualTo(404);
            assertThat(read(engineer, preview).path(0).path("filename").asText()).isEqualTo("release.pdf");
            String handoff = publishAndAgree(engineer, qa, draft, card, List.of(copy));
            assertThat(qa.status(card)).isEqualTo(404);
            assertThat(qa.status("/files/" + privateFile)).isEqualTo(404);
            var download = qa.get("/files/" + copy);
            assertThat(download.statusCode()).isEqualTo(200);
            assertThat(download.body()).isEqualTo(new String(pdf, StandardCharsets.UTF_8));
            assertThat(download.headers().firstValue("Content-Disposition").orElseThrow()).startsWith("attachment;");
            assertThat(download.headers().firstValue("Cache-Control").orElseThrow()).contains("no-store");
            assertThat(read(viewer, card + "/handoff-gates").path("blockingCount").asInt()).isEqualTo(1);
            assertThat(read(viewer, card + "/handoff-gates").path("gates").size()).isZero();
            String cardId = card.substring(card.lastIndexOf('/') + 1);
            var viewerSummary = read(viewer, fixture.source() + "/kanban").path("gateSummaries").path(cardId);
            assertThat(viewerSummary.path("blockingCount").asInt()).isEqualTo(1);
            assertThat(viewerSummary.path("reviewHandoffId").isNull()).isTrue();
            var requesterSummary = read(engineer, fixture.source() + "/kanban").path("gateSummaries").path(cardId);
            assertThat(requesterSummary.path("reviewHandoffId").asText()).isEqualTo(handoff.substring(handoff.lastIndexOf('/') + 1));
            assertThat(viewer.status(handoff)).isEqualTo(404);
            assertThat(viewer.status("/files/" + copy)).isEqualTo(404);
            assertThat(move(engineer, card, fixture.done())).isEqualTo(409);

            String evidence = handoff + "/evidence";
            Map<String, Object> foreign = submission(qa, handoff, "Foreign file", privateFile);
            assertThat(qa.send("POST", evidence, foreign, commandKey()).body()).contains("EVIDENCE_FILES_CHANGED");
            String stage = uploaded(qa, evidence + "/attachments", "qa-v1.pdf", syntheticPdf("QA report v1"));
            assertThat(engineer.status("/files/" + stage)).isEqualTo(404);
            assertThat(qa.send("POST", evidence, submission(qa, handoff, "Missing staged file"), commandKey()).body())
                    .contains("EVIDENCE_FILES_CHANGED");
            String expiring = uploaded(qa, evidence + "/attachments", "expiring.pdf", syntheticPdf("Expired evidence"));
            var reviewedFiles = submission(qa, handoff, "Includes an expiring file", stage, expiring);
            jdbc.sql("UPDATE files SET expires_at = clock_timestamp() - interval '1 second' WHERE id = :id")
                    .param("id", UUID.fromString(expiring)).update();
            assertThat(qa.send("POST", evidence, reviewedFiles, commandKey()).body()).contains("EVIDENCE_FILES_CHANGED");
            assertThat(read(qa, evidence).path("revisions").isEmpty()).isTrue();
            Map<String, Object> first = submission(qa, handoff, "Report v1", stage);
            Map<String, String> submitKey = commandKey();
            String v1 = responseId(qa.send("POST", evidence, first, submitKey), 201);
            assertThat(responseId(qa.send("POST", evidence, first, submitKey), 201)).isEqualTo(v1);
            assertThat(engineer.status("/files/" + stage)).isEqualTo(200);
            assertThat(qa.send("POST", evidence + "/approve", Map.of("deliveryId", v1), commandKey()).statusCode()).isEqualTo(403);
            assertThat(engineer.send("POST", evidence + "/request-changes",
                    Map.of("deliveryId", v1, "reason", "Add regression results")).statusCode()).isEqualTo(204);
            assertThat(read(qa, evidence).path("revisions").path(0).path("changeReason").asText()).isEqualTo("Add regression results");
            assertThat(engineer.send("POST", evidence + "/approve", Map.of("deliveryId", v1), commandKey()).statusCode()).isEqualTo(409);

            String stage2 = uploaded(qa, evidence + "/attachments", "qa-v2.pdf", syntheticPdf("QA report v2"));
            String v2 = responseId(qa.send("POST", evidence, submission(qa, handoff, "Report v2", stage2), commandKey()), 201);
            var stale = engineer.send("POST", evidence + "/approve", Map.of("deliveryId", v1), commandKey());
            assertThat(stale.statusCode()).isEqualTo(409);
            assertThat(stale.body()).contains("STALE_DELIVERY");
            assertThat(read(engineer, evidence).path("revisions").path(1).path("files").path(0).path("id").asText())
                    .isEqualTo(stage);
            assertThat(qa.send("DELETE", handoff + "/staged-files/" + stage, null).statusCode()).isEqualTo(404);
            long beforeProposal = version(engineer, handoff);
            assertThat(propose(engineer, handoff, "2030-01-12T11:30:00Z", beforeProposal)).isEqualTo(204);
            assertThat(engineer.send("POST", evidence + "/approve", Map.of("deliveryId", v2, "expectedVersion", beforeProposal), commandKey())
                    .body()).contains("STALE_PROPOSAL");
            var review = read(engineer, handoff);
            var inboxItem = read(engineer, "/workspaces/" + review.path("workspaceId").asText() + "/handoffs?group=NEEDS_YOU")
                    .path("items").path(0);
            assertThat(inboxItem.path("yourEvidenceAction").asBoolean()).isTrue();
            assertThat(inboxItem.path("yourDeadlineAction").asBoolean()).isFalse();
            var approval = Map.of("deliveryId", v2, "expectedProposalId", review.path("pending").path("id").asText(),
                    "expectedVersion", review.path("version").asLong());
            Map<String, String> approveKey = commandKey();
            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var a = executor.submit(() -> engineer.send("POST", evidence + "/approve", approval, approveKey));
                var b = executor.submit(() -> engineer.send("POST", evidence + "/approve", approval, approveKey));
                assertThat(responseId(a.get(15, TimeUnit.SECONDS), 200)).isEqualTo(v2);
                assertThat(responseId(b.get(15, TimeUnit.SECONDS), 200)).isEqualTo(v2);
            }
            assertThat(engineer.send("POST", evidence + "/approve", Map.of("deliveryId", v1), approveKey).body())
                    .contains("IDEMPOTENCY_CONFLICT");
            assertThat(countFor("handoff_acceptances", handoff)).isEqualTo(1);
            assertThat(approvalEvents(handoff)).isEqualTo(1);
            assertThat(read(engineer, handoff + "/history").path("items").path(0).path("proposalRevision").asInt())
                    .isEqualTo(review.path("pending").path("revision").asInt());
            assertThat(read(engineer, evidence).path("acceptance").path("deliveryRevisionId").asText()).isEqualTo(v2);
            assertThat(move(engineer, card, fixture.active())).isEqualTo(204);

            String cleanupDraft = newDraft(engineer, fixture, "Abandoned preview");
            String stagedCopy = createdId(engineer, "/handoff-drafts/" + cleanupDraft + "/attachments", Map.of("fileId", privateFile));
            jdbc.sql("UPDATE files SET expires_at = clock_timestamp() - interval '1 second' WHERE id = :id")
                    .param("id", UUID.fromString(stagedCopy)).update();
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(8);
            while (fileExists(stagedCopy) && System.nanoTime() < deadline) Thread.sleep(100);
            assertThat(fileExists(stagedCopy)).isFalse();
            assertThat(engineer.status("/files/" + privateFile)).isEqualTo(200);
        }
    }

    @Test
    void keepsMultipleGatesBlockedThroughApprovalRollbackCancellationAndReplacement() throws Exception {
        try (Browser admin = new Browser(); Browser engineer = new Browser(); Browser qa = new Browser()) {
            var fixture = weekFive(admin, engineer, qa, "Gates");
            String card = releaseCard(engineer, fixture);
            String first = publishAndAgree(engineer, qa, newDraft(engineer, fixture, "Primary"), card, List.of());
            String second = publishAndAgree(engineer, qa, newDraft(engineer, fixture, "Secondary"), card, List.of());
            assertThat(read(engineer, card + "/handoff-gates").path("blockingCount").asInt()).isEqualTo(2);
            String evidence = first + "/evidence";
            String delivery = responseId(qa.send("POST", evidence, submission(qa, first, "Rollback case"), commandKey()), 201);
            Map<String, String> key = commandKey();
            String failedHandoff = first.substring(first.lastIndexOf('/') + 1);
            jdbc.sql("ALTER TABLE outbox_events ADD CONSTRAINT week5_test_failure "
                    + "CHECK (event_type <> 'EVIDENCE_APPROVED' OR handoff_id <> '" + failedHandoff + "')").update();
            try {
                // Block the outbox insert after the approval has written state and history inside its transaction.
                try (var blocker = dataSource.getConnection(); var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                    blocker.setAutoCommit(false);
                    try {
                        try (var statement = blocker.createStatement()) { statement.execute("LOCK TABLE outbox_events IN SHARE MODE"); }
                        var approval = executor.submit(() -> engineer.send("POST", evidence + "/approve", Map.of("deliveryId", delivery), key));
                        awaitDatabaseLock("INSERT INTO outbox_events%");
                        assertThat(read(engineer, first).path("status").asText()).isEqualTo("IN_REVIEW");
                        var move = executor.submit(() -> move(engineer, card, fixture.done()));
                        awaitDatabaseLock("SELECT id FROM workspaces WHERE id = %FOR UPDATE");
                        blocker.commit();
                        assertThat(approval.get(15, TimeUnit.SECONDS).statusCode()).isEqualTo(500);
                        assertThat(move.get(15, TimeUnit.SECONDS)).isEqualTo(409);
                    } finally {
                        blocker.rollback();
                    }
                }
                assertThat(countFor("handoff_acceptances", first)).isZero();
                assertThat(approvalEvents(first)).isZero();
                assertThat(engineer.get(first + "/history").body()).doesNotContain("EVIDENCE_APPROVED");
                assertThat(read(engineer, card + "/handoff-gates").path("blockingCount").asInt()).isEqualTo(2);
            } finally {
                jdbc.sql("ALTER TABLE outbox_events DROP CONSTRAINT week5_test_failure").update();
            }

            assertThat(engineer.send("POST", evidence + "/approve", Map.of("deliveryId", delivery), key).statusCode()).isEqualTo(200);
            assertThat(move(engineer, card, fixture.done())).isEqualTo(409);
            assertThat(engineer.send("POST", second + "/cancel", Map.of("reason", "Route stopped",
                    "expectedVersion", version(engineer, second))).statusCode()).isEqualTo(204);
            assertThat(move(engineer, card, fixture.active())).isEqualTo(409);
            var review = read(admin, card + "/handoff-gates").path("gates").valueStream()
                    .filter(gate -> gate.path("cancellationReview").asBoolean()).findFirst().orElseThrow();
            assertThat(review.path("sharedHandoffId").isNull()).isTrue();
            String gatePath = card + "/handoff-gates/" + review.path("id").asText();
            String replacement = publishAndAgree(engineer, qa, newDraft(engineer, fixture, "Replacement"), null, List.of());
            String replacementId = replacement.substring(replacement.lastIndexOf('/') + 1);
            String candidates = card + "/handoff-gates/candidates";
            var attach = read(engineer, candidates).valueStream().toList();
            assertThat(attach).hasSize(1);
            assertThat(attach.getFirst().path("id").asText()).isEqualTo(replacementId);
            assertThat(attach.getFirst().path("title").asText()).isEqualTo("Replacement");
            assertThat(qa.status(candidates)).isEqualTo(404);
            String replacing = candidates + "?replacing=" + review.path("id").asText();
            assertThat(engineer.status(replacing)).isEqualTo(403);
            var eligibleReplacements = read(admin, replacing).valueStream().toList();
            assertThat(eligibleReplacements).hasSize(1);
            assertThat(eligibleReplacements.getFirst().path("id").asText()).isEqualTo(replacementId);
            assertThat(eligibleReplacements.getFirst().path("title").isNull()).isTrue();
            var replace = Map.of("handoffId", replacementId, "reason", "Use the current QA path");
            assertThat(engineer.send("POST", gatePath + "/replace", replace).statusCode()).isEqualTo(403);
            assertThat(admin.send("POST", gatePath + "/replace", replace).statusCode()).isEqualTo(204);
            assertThat(read(engineer, card + "/handoff-gates").path("blockingCount").asInt()).isEqualTo(1);
            assertThat(move(engineer, card, fixture.active())).isEqualTo(409);
            assertThat(engineer.send("POST", replacement + "/cancel", Map.of("reason", "Pilot cancelled",
                    "expectedVersion", version(engineer, replacement))).statusCode()).isEqualTo(204);
            String waiver = read(admin, card + "/handoff-gates").path("gates").valueStream()
                    .filter(gate -> gate.path("cancellationReview").asBoolean()).findFirst().orElseThrow().path("id").asText();
            assertThat(admin.send("POST", card + "/handoff-gates/" + waiver + "/waive",
                    Map.of("reason", "Board owner accepted the risk")).statusCode()).isEqualTo(204);
            assertThat(move(engineer, card, fixture.done())).isEqualTo(204);
            assertThat(engineer.get(card + "/activity").body()).contains("Replaced the cancelled handoff", "Waived the cancelled handoff");
        }
    }

    @Test
    void serializesApprovalAgainstResubmissionAndPreventsSelfApprovalAfterReassignment() throws Exception {
        try (Browser admin = new Browser(); Browser engineer = new Browser(); Browser qa = new Browser()) {
            var fixture = weekFive(admin, engineer, qa, "Race");
            String card = releaseCard(engineer, fixture);
            String handoff = publishAndAgree(engineer, qa, newDraft(engineer, fixture, "Concurrent review"), card, List.of());
            String path = handoff + "/evidence";
            String v1 = responseId(qa.send("POST", path, submission(qa, handoff, "Concurrent v1"), commandKey()), 201);
            var second = submission(qa, handoff, "Concurrent v2");
            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var start = new java.util.concurrent.CountDownLatch(1);
                var approve = executor.submit(() -> { start.await(); return engineer.send("POST", path + "/approve",
                        Map.of("deliveryId", v1), commandKey()); });
                var resubmit = executor.submit(() -> { start.await(); return qa.send("POST", path, second, commandKey()); });
                start.countDown();
                int approvalStatus = approve.get(15, TimeUnit.SECONDS).statusCode();
                var submission = resubmit.get(15, TimeUnit.SECONDS);
                if (approvalStatus == 200) {
                    assertThat(submission.statusCode()).isEqualTo(409);
                    assertThat(read(engineer, path).path("acceptance").path("deliveryRevisionId").asText()).isEqualTo(v1);
                    assertThat(move(engineer, card, fixture.active())).isEqualTo(204);
                } else {
                    assertThat(approvalStatus).isEqualTo(409);
                    String v2 = responseId(submission, 201);
                    assertThat(read(engineer, path).path("currentDeliveryId").asText()).isEqualTo(v2);
                    assertThat(move(engineer, card, fixture.active())).isEqualTo(409);
                    assertThat(engineer.send("POST", path + "/approve", Map.of("deliveryId", v2), commandKey()).statusCode()).isEqualTo(200);
                }
                assertThat(approvalEvents(handoff)).isEqualTo(1);
            }

            String reassigned = publishAndAgree(engineer, qa, newDraft(engineer, fixture, "Reassigned report"), null, List.of());
            String delivery = responseId(qa.send("POST", reassigned + "/evidence", submission(qa, reassigned, "Ravi report"), commandKey()), 201);
            grant(admin, fixture.source(), "ravi@example.test", "MEMBER");
            grant(admin, fixture.target(), "nila@example.test", "MEMBER");
            String handoffId = reassigned.substring(reassigned.lastIndexOf('/') + 1);
            assertThat(admin.send("PATCH", fixture.target() + "/handoff-participants/" + handoffId,
                    Map.of("userId", user("nila@example.test"), "expectedVersion", version(engineer, reassigned))).statusCode()).isEqualTo(204);
            assertThat(admin.send("PATCH", fixture.source() + "/handoff-participants/" + handoffId,
                    Map.of("userId", user("ravi@example.test"), "expectedVersion", version(engineer, reassigned))).statusCode()).isEqualTo(204);
            assertThat(qa.send("POST", reassigned + "/evidence/approve",
                    Map.of("deliveryId", delivery), commandKey()).statusCode()).isEqualTo(403);
            assertThat(engineer.status(reassigned + "/evidence")).isEqualTo(404);
            assertThat(countFor("handoff_acceptances", reassigned)).isZero();
        }
    }

    @Test
    void liveNotificationsRespectBoardScopeRevocationAndSessionLogout() throws Exception {
        try (Browser admin = new Browser(); Browser engineer = new Browser(); Browser qa = new Browser();
                Browser signedOut = new Browser()) {
            var fixture = weekFive(admin, engineer, qa, "Notifications");
            assertThat(signedOut.status("/events")).isEqualTo(401);

            try (var engineeringStream = new RefreshStream(engineer); var qaStream = new RefreshStream(qa)) {
                String card = releaseCard(engineer, fixture);
                UUID foreign = outboxEvent("CARD_CREATED", UUID.fromString(card.substring("/cards/".length())));
                assertThat(engineeringStream.waitFor(foreign, 5000)).isEqualTo("board");
                assertThat(qaStream.waitFor(foreign, 650)).isNull();
                assertThat(qa.get("/notifications").body()).doesNotContain(foreign.toString());
                assertThat(qa.send("POST", "/notifications/" + foreign + "/read", null).statusCode()).isEqualTo(404);

                String id = newDraft(engineer, fixture, "Week 6 shared review");
                String handoff = "/handoffs/" + id;
                String published = responseId(engineer.send("POST", handoff + "/publish",
                        publication(engineer, id, null, List.of()), commandKey()), 200);
                assertThat(published).isEqualTo(id);
                UUID publication = outboxEvent("HANDOFF_PUBLISHED", UUID.fromString(id));
                assertThat(qaStream.waitFor(publication, 5000)).isEqualTo("handoff");
                assertThat(engineeringStream.waitFor(publication, 5000)).isEqualTo("handoff");
                var notification = notification(qa, publication);
                assertThat(notification.path("title").asText()).isEqualTo("Week 6 shared review");
                assertThat(notification.path("handoffId").asText()).isEqualTo(id);
                assertThat(notification.path("readAt").isNull()).isTrue();
                assertThat(qa.get("/notifications").body()).doesNotContain("Share the scoped QA report.");
                assertThat(qa.send("POST", "/notifications/" + publication + "/read", null).statusCode()).isEqualTo(204);
                assertThat(qa.send("POST", "/notifications/" + publication + "/read", null).statusCode()).isEqualTo(204);
                assertThat(notification(qa, publication).path("readAt").isTextual()).isTrue();

                UUID queued = UUID.randomUUID();
                jdbc.sql("""
                        INSERT INTO outbox_events (id, actor_id, handoff_id, event_type, resource_id, available_at)
                        VALUES (:id, :actor, :handoff, 'MESSAGE_POSTED', :id, clock_timestamp() + interval '1 hour')
                        """).param("id", queued).param("actor", user("asha@example.test"))
                        .param("handoff", UUID.fromString(id)).update();
                assertThat(admin.send("PATCH", fixture.target() + "/members/" + user("ravi@example.test"),
                        Map.of("role", "MEMBER", "status", "SUSPENDED")).statusCode()).isEqualTo(204);
                jdbc.sql("UPDATE outbox_events SET available_at = clock_timestamp() WHERE id = :id")
                        .param("id", queued).update();

                assertThat(engineeringStream.waitFor(queued, 5000)).isEqualTo("message");
                assertThat(qaStream.waitFor(queued, 650)).isNull();
                assertThat(qa.status(handoff)).isEqualTo(404);
                assertThat(qa.get("/notifications").body()).doesNotContain(publication.toString(), id, "Week 6 shared review");
                assertThat(qa.send("POST", "/notifications/" + publication + "/read", null).statusCode()).isEqualTo(404);
                assertThat(receipts(queued, user("ravi@example.test"))).isZero();

                assertThat(qa.send("POST", "/session/logout", null).statusCode()).isEqualTo(204);
                qaStream.closed.get(12, TimeUnit.SECONDS);
                assertThat(qa.status("/events")).isEqualTo(401);
            }
        }
    }

    @Test
    void retriesCommittedOutboxEventsWithoutDuplicatingReceipts() throws Exception {
        try (Browser admin = new Browser(); Browser engineer = new Browser(); Browser qa = new Browser()) {
            var fixture = weekFive(admin, engineer, qa, "DeliveryRetry");
            UUID board = UUID.fromString(fixture.source().substring("/boards/".length()));
            UUID event = UUID.randomUUID();
            UUID recipient = user("asha@example.test");
            jdbc.sql("ALTER TABLE notifications ADD CONSTRAINT week6_retry_failure CHECK (event_id <> '" + event + "')").update();
            try (var transaction = dataSource.getConnection()) {
                transaction.setAutoCommit(false);
                try (var insert = transaction.prepareStatement("""
                        INSERT INTO outbox_events (id, board_id, event_type, resource_id) VALUES (?, ?, 'CARD_UPDATED', ?)
                        """)) {
                    insert.setObject(1, event);
                    insert.setObject(2, board);
                    insert.setObject(3, board);
                    insert.executeUpdate();
                    assertThat(visibleOutbox(event)).isFalse();
                    assertThat(receipts(event, recipient)).isZero();
                    transaction.commit();
                }
                await(() -> attempted(event) > 0);
                assertThat(delivered(event)).isFalse();
                assertThat(receipts(event, recipient)).isZero();
            } finally {
                jdbc.sql("ALTER TABLE notifications DROP CONSTRAINT week6_retry_failure").update();
            }

            await(() -> delivered(event));
            assertThat(attempted(event)).isGreaterThan(1);
            assertThat(receipts(event, recipient)).isEqualTo(1);
            var first = notification(engineer, event);
            assertThat(first.path("eventType").asText()).isEqualTo("CARD_UPDATED");
            assertThat(engineer.send("POST", "/notifications/" + event + "/read", null).statusCode()).isEqualTo(204);
            String readAt = notification(engineer, event).path("readAt").asText();

            int completedAttempts = attempted(event);
            jdbc.sql("UPDATE outbox_events SET delivered_at = NULL, available_at = clock_timestamp() WHERE id = :id")
                    .param("id", event).update();
            await(() -> attempted(event) > completedAttempts && delivered(event));
            assertThat(receipts(event, recipient)).isEqualTo(1);
            assertThat(notification(engineer, event).path("readAt").asText()).isEqualTo(readAt);
        }
    }

    private UUID outboxEvent(String type, UUID resource) {
        return jdbc.sql("SELECT id FROM outbox_events WHERE event_type = :type AND resource_id = :resource")
                .param("type", type).param("resource", resource).query(UUID.class).single();
    }

    private JsonNode notification(Browser browser, UUID event) throws Exception {
        return read(browser, "/notifications").path("items").valueStream()
                .filter(item -> event.toString().equals(item.path("id").asText())).findFirst().orElseThrow();
    }

    private long receipts(UUID event, UUID recipient) {
        return jdbc.sql("SELECT count(*) FROM notifications WHERE event_id = :id AND recipient_id = :recipient")
                .param("id", event).param("recipient", recipient).query(Long.class).single();
    }

    private boolean visibleOutbox(UUID event) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM outbox_events WHERE id = :id)")
                .param("id", event).query(Boolean.class).single();
    }

    private int attempted(UUID event) {
        return jdbc.sql("SELECT attempts FROM outbox_events WHERE id = :id")
                .param("id", event).query(Integer.class).single();
    }

    private boolean delivered(UUID event) {
        return jdbc.sql("SELECT delivered_at IS NOT NULL FROM outbox_events WHERE id = :id")
                .param("id", event).query(Boolean.class).single();
    }

    private void await(java.util.function.BooleanSupplier condition) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < deadline) {
            if (condition.getAsBoolean()) return;
            Thread.sleep(40);
        }
        assertThat(condition.getAsBoolean()).isTrue();
    }

    private final class RefreshStream implements AutoCloseable {
        private final InputStream input;
        private final LinkedBlockingQueue<Frame> frames = new LinkedBlockingQueue<>();
        private final CompletableFuture<Void> closed = new CompletableFuture<>();

        private RefreshStream(Browser browser) throws Exception {
            var response = browser.client.send(browser.request("/events").header("Accept", "text/event-stream").build(),
                    HttpResponse.BodyHandlers.ofInputStream());
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(response.headers().firstValue("Content-Type").orElseThrow()).startsWith("text/event-stream");
            input = response.body();
            Thread.ofVirtual().start(this::collect);
        }

        private void collect() {
            try (var lines = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8))) {
                String event = null;
                String data = null;
                for (String line; (line = lines.readLine()) != null;) {
                    if (line.startsWith("id:")) event = line.substring(3).strip();
                    if (line.startsWith("data:")) data = line.substring(5).strip();
                    if (line.isEmpty()) {
                        if (event != null && data != null) frames.add(new Frame(event, data));
                        event = null;
                        data = null;
                    }
                }
            } catch (IOException connectionClosed) {
                // The HTTP client can surface EOF or an I/O error after session invalidation.
            } finally {
                closed.complete(null);
            }
        }

        private String waitFor(UUID id, long timeoutMs) throws InterruptedException {
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
            long remaining;
            while ((remaining = deadline - System.nanoTime()) > 0) {
                Frame frame = frames.poll(remaining, TimeUnit.NANOSECONDS);
                if (frame == null) break;
                assertThat(frame.data()).isIn("board", "handoff", "message", "access");
                if (frame.id().equals(id.toString())) return frame.data();
            }
            return null;
        }

        @Override
        public void close() throws IOException {
            input.close();
        }
    }

    private record Frame(String id, String data) {}

    private WeekFive weekFive(Browser admin, Browser engineer, Browser qa, String label) throws Exception {
        admin.signIn("dev@example.test", DEMO_PASSWORD);
        engineer.signIn("asha@example.test", DEMO_PASSWORD);
        qa.signIn("ravi@example.test", DEMO_PASSWORD);
        UUID workspace = UUID.randomUUID();
        jdbc.sql("INSERT INTO workspaces (id, name, time_zone) VALUES (:id, :name, 'UTC')")
                .param("id", workspace).param("name", "Week 5 " + label).update();
        jdbc.sql("""
                INSERT INTO workspace_memberships (workspace_id, user_id, role)
                SELECT :workspace, id, CASE email_normalized WHEN 'dev@example.test' THEN 'OWNER'
                    WHEN 'meera@example.test' THEN 'VIEWER' ELSE 'MEMBER' END
                FROM users WHERE email_normalized IN
                    ('dev@example.test', 'asha@example.test', 'ravi@example.test', 'meera@example.test', 'nila@example.test')
                """).param("workspace", workspace).update();
        String path = "/workspaces/" + workspace;
        String sourceId = createdId(admin, path + "/boards", Map.of("title", "Week 5 " + label + " Engineering"));
        String targetId = createdId(admin, path + "/boards", Map.of("title", "Week 5 " + label + " QA"));
        String source = "/boards/" + sourceId;
        String target = "/boards/" + targetId;
        grant(admin, source, "asha@example.test", "MEMBER");
        grant(admin, target, "ravi@example.test", "MEMBER");
        String route = createdId(admin, path + "/handoff-routes", Map.of("sourceBoardId", sourceId, "targetBoardId", targetId,
                "coordinatorId", user("ravi@example.test"), "alias", "Evidence review"));
        var columns = read(engineer, source + "/kanban").path("columns");
        return new WeekFive(source, target, route, column(columns, "TODO"), column(columns, "ACTIVE"), column(columns, "DONE"));
    }

    private String column(JsonNode columns, String category) {
        return columns.valueStream().filter(column -> category.equals(column.path("category").asText()))
                .findFirst().orElseThrow().path("id").asText();
    }

    private String releaseCard(Browser engineer, WeekFive fixture) throws Exception {
        return "/cards/" + createdId(engineer, fixture.source() + "/columns/" + fixture.todo() + "/cards",
                Map.of("title", "Release v2.4", "description", "", "priority", "NORMAL", "labelIds", List.of()));
    }

    private String newDraft(Browser engineer, WeekFive fixture, String title) throws Exception {
        return createdId(engineer, fixture.source() + "/handoff-drafts", Map.of("routeId", fixture.route(),
                "title", title, "brief", "Share the scoped QA report.", "deadline", "2030-01-04T17:00:00+05:30",
                "timeZone", "Asia/Kolkata", "reason", "Release review"));
    }

    private String publishAndAgree(Browser engineer, Browser qa, String draft, String card, List<String> files) throws Exception {
        String handoff = "/handoffs/" + draft;
        assertThat(responseId(engineer.send("POST", handoff + "/publish", publication(engineer, draft, card, files), commandKey()), 200)).isEqualTo(draft);
        assertThat(decide(qa, read(qa, handoff).path("pending").path("id").asText(), "accept")).isEqualTo(204);
        return handoff;
    }

    private Map<String, Object> publication(Browser requester, String draft, String card, List<String> files) throws Exception {
        var preview = read(requester, "/handoff-drafts/" + draft);
        Map<String, Object> body = new HashMap<>();
        body.put("expectedVersion", preview.path("version").asLong());
        body.put("expectedRouteVersion", preview.path("routeVersion").asLong());
        body.put("standalone", card == null);
        body.put("attachmentIds", files);
        if (card != null) body.put("cardId", card.substring("/cards/".length()));
        return body;
    }

    private Map<String, Object> submission(Browser qa, String handoff, String description, String... ids) throws Exception {
        return Map.of("description", description, "expectedVersion", version(qa, handoff), "attachmentIds", List.of(ids));
    }

    private Map<String, String> commandKey() {
        return Map.of("Idempotency-Key", UUID.randomUUID().toString());
    }

    private String responseId(HttpResponse<String> response, int status) throws Exception {
        assertThat(response.statusCode()).withFailMessage("HTTP %s: %s", response.statusCode(), response.body()).isEqualTo(status);
        return json.readTree(response.body()).path("id").asText();
    }

    private int move(Browser browser, String card, String column) throws Exception {
        return browser.send("POST", card + "/move", Map.of("columnId", column, "expectedVersion", version(browser, card))).statusCode();
    }

    private int countFor(String table, String handoff) {
        return jdbc.sql("SELECT count(*) FROM " + table + " WHERE handoff_id = :id")
                .param("id", UUID.fromString(handoff.substring(handoff.lastIndexOf('/') + 1))).query(Integer.class).single();
    }

    private int approvalEvents(String handoff) {
        return jdbc.sql("SELECT count(*) FROM outbox_events WHERE handoff_id = :id AND event_type = 'EVIDENCE_APPROVED'")
                .param("id", UUID.fromString(handoff.substring(handoff.lastIndexOf('/') + 1))).query(Integer.class).single();
    }

    private boolean fileExists(String file) {
        return jdbc.sql("SELECT EXISTS (SELECT 1 FROM files WHERE id = :id)")
                .param("id", UUID.fromString(file)).query(Boolean.class).single();
    }

    private void awaitDatabaseLock(String queryPattern) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (System.nanoTime() < deadline) {
            if (jdbc.sql("""
                    SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'
                        AND query LIKE :pattern)
                    """).param("pattern", queryPattern).query(Boolean.class).single()) return;
            Thread.sleep(25);
        }
        throw new AssertionError("Expected a database lock for " + queryPattern);
    }

    private byte[] syntheticPdf(String label) {
        return ("%PDF-1.4\n% Synthetic integration fixture: " + label + "\n%%EOF\n").getBytes(StandardCharsets.UTF_8);
    }

    private String uploaded(Browser browser, String path, String name, byte[] bytes) throws Exception {
        return responseId(browser.upload(path, name, "application/pdf", bytes, true), 201);
    }

    private record WeekFive(String source, String target, String route, String todo, String active, String done) {}

    private void grant(Browser browser, String board, String email, String role) throws Exception {
        assertThat(browser.send("POST", board + "/members", Map.of("email", email, "role", role)).statusCode()).isEqualTo(201);
    }

    private JsonNode read(Browser browser, String path) throws Exception {
        var response = browser.get(path);
        assertThat(response.statusCode()).withFailMessage("GET %s failed", path).isEqualTo(200);
        return json.readTree(response.body());
    }

    private long version(Browser browser, String handoff) throws Exception {
        return read(browser, handoff).path("version").asLong();
    }

    private int propose(Browser browser, String handoff, String deadline, long version) throws Exception {
        return browser.send("POST", handoff + "/deadline-proposals", Map.of("deadline", deadline,
                "timeZone", "Asia/Kolkata", "reason", "Review timing", "expectedVersion", version)).statusCode();
    }

    private int decide(Browser browser, String proposal, String decision) throws Exception {
        return browser.send("POST", "/deadline-proposals/" + proposal + "/" + decision, null).statusCode();
    }

    private String createdId(Browser browser, String path, Map<String, ?> input) throws Exception {
        var response = browser.send("POST", path, input);
        assertThat(response.statusCode()).withFailMessage("POST %s did not create a resource", path).isEqualTo(201);
        return json.readTree(response.body()).path("id").asText();
    }

    private UUID workspace(String name) {
        return jdbc.sql("SELECT id FROM workspaces WHERE name = :name").param("name", name).query(UUID.class).single();
    }

    private UUID board(String title) {
        return jdbc.sql("SELECT id FROM boards WHERE title = :title").param("title", title).query(UUID.class).single();
    }

    private UUID user(String email) {
        return jdbc.sql("SELECT id FROM users WHERE email_normalized = :email").param("email", email).query(UUID.class).single();
    }

    private String mailedToken(String recipient, String subject, String view) throws Exception {
        String mail = "http://" + mailpit.getHost() + ":" + mailpit.getMappedPort(8025) + "/api/v1/";
        try (HttpClient client = HttpClient.newHttpClient()) {
            JsonNode inbox = json.readTree(client.send(HttpRequest.newBuilder(URI.create(mail + "messages"))
                    .timeout(Duration.ofSeconds(10)).build(), HttpResponse.BodyHandlers.ofString()).body());
            String id = inbox.path("messages").valueStream()
                    .filter(message -> subject.equals(message.path("Subject").asText()) && recipient.equals(message.path("To").path(0).path("Address").asText()))
                    .map(message -> message.path("ID").asText()).findFirst().orElseThrow();
            JsonNode message = json.readTree(client.send(HttpRequest.newBuilder(URI.create(mail + "message/" + id))
                    .timeout(Duration.ofSeconds(10)).build(), HttpResponse.BodyHandlers.ofString()).body());
            var matcher = Pattern.compile("view=" + view + "#token=([A-Za-z0-9_-]{43})").matcher(message.path("Text").asText());
            assertThat(matcher.find()).isTrue();
            return matcher.group(1);
        }
    }

    private final class Browser implements AutoCloseable {
        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        private HttpRequest.Builder request(String path) {
            return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1" + path))
                    .timeout(Duration.ofSeconds(10));
        }

        HttpResponse<String> get(String path) throws Exception {
            return client.send(request(path).build(), HttpResponse.BodyHandlers.ofString());
        }

        int status(String path) throws Exception {
            return get(path).statusCode();
        }

        HttpResponse<String> postWithoutCsrf(String path) throws Exception {
            return client.send(request(path).POST(HttpRequest.BodyPublishers.noBody()).build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> upload(String path, String name, String type, byte[] bytes, boolean complete) throws Exception {
            String boundary = "synthetic-" + UUID.randomUUID();
            String header = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + name
                    + "\"\r\nContent-Type: " + type + "\r\n\r\n";
            String end = complete ? "\r\n--" + boundary + "--\r\n" : "";
            var publisher = HttpRequest.BodyPublishers.concat(HttpRequest.BodyPublishers.ofString(header),
                    HttpRequest.BodyPublishers.ofByteArray(bytes), HttpRequest.BodyPublishers.ofString(end));
            return client.send(csrfRequest(path).header("Content-Type", "multipart/form-data; boundary=" + boundary)
                    .POST(publisher).build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> send(String method, String path, Map<String, ?> body) throws Exception {
            return send(method, path, body, Map.of());
        }

        HttpResponse<String> send(String method, String path, Map<String, ?> body, Map<String, String> headers) throws Exception {
            var publisher = body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body));
            var request = csrfRequest(path).header("Content-Type", "application/json").method(method, publisher);
            headers.forEach(request::header);
            return client.send(request.build(),
                    HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> logIn(String email, String password) throws Exception {
            String form = "email=" + URLEncoder.encode(email, StandardCharsets.UTF_8)
                    + "&password=" + URLEncoder.encode(password, StandardCharsets.UTF_8);
            return client.send(csrfRequest("/session").header("Content-Type", "application/x-www-form-urlencoded")
                    .POST(HttpRequest.BodyPublishers.ofString(form)).build(), HttpResponse.BodyHandlers.ofString());
        }

        void signIn(String email, String password) throws Exception {
            get("/csrf");
            String before = sessionId();
            var response = logIn(email, password);
            assertThat(response.statusCode()).isEqualTo(204);
            assertThat(before.equals(sessionId())).isFalse();
            assertThat(response.headers().allValues("Set-Cookie").stream()
                    .anyMatch(cookie -> cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax"))).isTrue();
        }

        private String sessionId() {
            return cookies.getCookieStore().getCookies().stream()
                    .filter(cookie -> "SESSION".equals(cookie.getName()))
                    .map(HttpCookie::getValue).findFirst().orElseThrow();
        }

        private HttpRequest.Builder csrfRequest(String path) throws Exception {
            JsonNode csrf = json.readTree(get("/csrf").body());
            return request(path).header(csrf.path("headerName").asText(), csrf.path("token").asText());
        }

        @Override
        public void close() {
            client.close();
        }
    }

    private HttpResponse<String> get(HttpClient client, String path) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                .timeout(Duration.ofSeconds(10))
                .build();
        return client.send(request, HttpResponse.BodyHandlers.ofString());
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class DatabaseConfiguration {

        @Bean
        @ServiceConnection
        PostgreSQLContainer postgres() {
            return new PostgreSQLContainer("postgres:17");
        }

        @Bean
        GenericContainer<?> mailpit() {
            return new GenericContainer<>("axllent/mailpit:v1.35.1").withExposedPorts(1025, 8025)
                    .waitingFor(Wait.forHttp("/").forPort(8025));
        }

        @Bean
        DynamicPropertyRegistrar testMail(@Qualifier("mailpit") GenericContainer<?> mailpit) {
            return properties -> {
                properties.add("spring.mail.host", mailpit::getHost);
                properties.add("spring.mail.port", () -> mailpit.getMappedPort(1025));
            };
        }

        @Bean
        GenericContainer<?> storage() {
            return new GenericContainer<>("rustfs/rustfs:1.0.0").withExposedPorts(9000)
                    .withEnv("RUSTFS_ACCESS_KEY", "kanban-test")
                    .withEnv("RUSTFS_SECRET_KEY", "kanban-test-storage")
                    .withEnv("RUSTFS_ADDRESS", ":9000")
                    .withCommand("/data").waitingFor(Wait.forHttp("/health").forPort(9000));
        }

        @Bean
        DynamicPropertyRegistrar testStorage(@Qualifier("storage") GenericContainer<?> storage) {
            return properties -> {
                properties.add("KANBAN_STORAGE_ENDPOINT", () -> "http://" + storage.getHost() + ":" + storage.getMappedPort(9000));
                properties.add("KANBAN_STORAGE_ACCESS_KEY", () -> "kanban-test");
                properties.add("KANBAN_STORAGE_SECRET_KEY", () -> "kanban-test-storage");
                properties.add("KANBAN_STORAGE_CREATE_BUCKET", () -> true);
            };
        }
    }
}
