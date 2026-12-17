package com.scheduler.kanban;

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
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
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
        properties = {"server.servlet.session.cookie.secure=false", "kanban.demo.password=Demo integration password"})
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
    private ObjectMapper json;

    @Autowired
    private GenericContainer<?> mailpit;

    @Test
    void migratesAnEmptyDatabaseAndServesTheFrontendAndReadiness() throws Exception {
        assertThat(jdbc.sql("SELECT to_regclass('public.workspaces') IS NOT NULL")
                .query(Boolean.class)
                .single()).isTrue();

        try (HttpClient client = HttpClient.newHttpClient()) {
            HttpResponse<String> home = get(client, "/");
            assertThat(home.statusCode()).isEqualTo(200);
            assertThat(home.body()).contains("<title>Kanban</title>", "/assets/");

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

        HttpResponse<String> send(String method, String path, Map<String, ?> body) throws Exception {
            var publisher = body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body));
            return client.send(csrfRequest(path).header("Content-Type", "application/json").method(method, publisher).build(),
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
        DynamicPropertyRegistrar testMail(GenericContainer<?> mailpit) {
            return properties -> {
                properties.add("spring.mail.host", mailpit::getHost);
                properties.add("spring.mail.port", () -> mailpit.getMappedPort(1025));
            };
        }
    }
}
