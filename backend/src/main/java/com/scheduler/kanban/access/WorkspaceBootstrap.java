package com.scheduler.kanban.access;

import java.nio.charset.StandardCharsets;
import java.time.ZoneId;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@Profile("demo")
class DemoWorkspace implements ApplicationRunner {

    private final JdbcClient jdbc;
    private final PasswordEncoder passwords;
    private final String password;

    DemoWorkspace(JdbcClient jdbc, PasswordEncoder passwords, @Value("${kanban.demo.password:}") String password) {
        this.jdbc = jdbc;
        this.passwords = passwords;
        this.password = password;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        UUID pilot = id("pilot");
        int created = jdbc.sql("""
                INSERT INTO workspaces (id, name, time_zone) VALUES (:id, 'Release Pilot', 'Asia/Kolkata')
                ON CONFLICT (id) DO NOTHING
                """).param("id", pilot).update();
        if (created == 0) {
            return;
        }
        String demoPassword = AccountLinks.requirePassword(password);
        UUID outside = id("outside");
        jdbc.sql("INSERT INTO workspaces (id, name, time_zone) VALUES (:id, 'Independent Workspace', 'UTC')")
                .param("id", outside).update();
        account(pilot, "nila", "OWNER", demoPassword);
        account(pilot, "dev", "ADMIN", demoPassword);
        UUID asha = account(pilot, "asha", "MEMBER", demoPassword);
        UUID ravi = account(pilot, "ravi", "MEMBER", demoPassword);
        UUID meera = account(pilot, "meera", "VIEWER", demoPassword);
        UUID ishan = account(outside, "ishan", "OWNER", demoPassword);
        board(pilot, "Engineering", asha);
        board(pilot, "QA", ravi);
        board(outside, "Independent Board", ishan);
        jdbc.sql("""
                INSERT INTO board_memberships (workspace_id, board_id, user_id, role)
                VALUES (:workspace, :board, :user, 'VIEWER')
                """).param("workspace", pilot).param("board", id("Engineering")).param("user", meera).update();
    }

    private UUID account(UUID workspace, String name, String role, String password) {
        UUID user = id(name);
        jdbc.sql("INSERT INTO users (id, email_normalized, password_hash) VALUES (:id, :email, :password)")
                .param("id", user).param("email", name + "@example.test").param("password", passwords.encode(password)).update();
        jdbc.sql("INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES (:workspace, :user, :role)")
                .param("workspace", workspace).param("user", user).param("role", role).update();
        return user;
    }

    private void board(UUID workspace, String title, UUID admin) {
        UUID board = id(title);
        jdbc.sql("""
                INSERT INTO boards (id, workspace_id, title, position)
                SELECT :board, :workspace, :title, COALESCE(MAX(position) + 1, 0)
                FROM boards WHERE workspace_id = :workspace AND archived_at IS NULL
                """)
                .param("board", board).param("workspace", workspace).param("title", title).update();
        jdbc.sql("SELECT add_default_board_columns(:board)").param("board", board).query().singleRow();
        jdbc.sql("""
                INSERT INTO board_memberships (workspace_id, board_id, user_id, role)
                VALUES (:workspace, :board, :admin, 'ADMIN')
                """).param("workspace", workspace).param("board", board).param("admin", admin).update();
    }

    static UUID id(String key) {
        return UUID.nameUUIDFromBytes(("kanban-demo:" + key).getBytes(StandardCharsets.UTF_8));
    }
}

@Component
@Profile("bootstrap & !demo")
class WorkspaceBootstrap implements ApplicationRunner {

    private final JdbcClient jdbc;
    private final PasswordEncoder passwords;
    private final String email;
    private final String password;
    private final String title;
    private final String timeZone;

    WorkspaceBootstrap(JdbcClient jdbc, PasswordEncoder passwords,
            @Value("${kanban.bootstrap.email:}") String email, @Value("${kanban.bootstrap.password:}") String password,
            @Value("${kanban.bootstrap.workspace:}") String title, @Value("${kanban.bootstrap.time-zone:UTC}") String timeZone) {
        this.jdbc = jdbc;
        this.passwords = passwords;
        this.email = email;
        this.password = password;
        this.title = title;
        this.timeZone = timeZone;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        jdbc.sql("LOCK TABLE workspaces IN SHARE ROW EXCLUSIVE MODE").update();
        if (jdbc.sql("SELECT EXISTS (SELECT 1 FROM workspaces)").query(Boolean.class).single()) {
            return;
        }
        String normalized = AccountLinks.normalizeEmail(email);
        if (!normalized.matches("[^\\s@]+@[^\\s@]+") || normalized.length() > 254 || title.isBlank()) {
            throw new IllegalStateException("Set the bootstrap email and workspace name before provisioning an owner.");
        }
        UUID workspace = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        jdbc.sql("INSERT INTO workspaces (id, name, time_zone) VALUES (:id, :title, :timeZone)")
                .param("id", workspace).param("title", title.strip()).param("timeZone", ZoneId.of(timeZone).getId()).update();
        jdbc.sql("INSERT INTO users (id, email_normalized, password_hash) VALUES (:id, :email, :hash)")
                .param("id", owner).param("email", normalized)
                .param("hash", passwords.encode(AccountLinks.requirePassword(password))).update();
        jdbc.sql("INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES (:workspace, :owner, 'OWNER')")
                .param("workspace", workspace).param("owner", owner).update();
    }
}
