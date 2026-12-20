package com.scheduler.kanban.access;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

import tools.jackson.databind.json.JsonMapper;

class DemoWorkspaceTest {

    private static final String ACCOUNTS = """
            {"nila":"Test password for Nila","dev":"Test password for Dev","asha":"Test password for Asha",\
            "ravi":"Test password for Ravi","meera":"Test password for Meera","ishan":"Test password for Ishan"}
            """;

    private final JsonMapper json = JsonMapper.builder().build();

    @Test
    void usesTheAssignedPasswordForEachHostedAccount() {
        var passwordFor = DemoWorkspace.passwordForAccount(json, "", ACCOUNTS);

        assertEquals("Test password for Dev", passwordFor.apply("dev"));
        assertEquals("Test password for Asha", passwordFor.apply("asha"));
    }

    @Test
    void rejectsSharedOrIncompleteHostedCredentials() {
        String shared = ACCOUNTS.replace("Test password for Asha", "Test password for Dev");
        assertThrows(IllegalStateException.class, () -> DemoWorkspace.passwordForAccount(json, "", shared));
        assertThrows(IllegalStateException.class, () -> DemoWorkspace.passwordForAccount(json, "", "{}"));
    }
}
