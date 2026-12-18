package com.scheduler.kanban.access;

import java.io.Serial;
import java.util.List;
import java.util.UUID;

import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.userdetails.User;

public final class AccountPrincipal extends User {

    @Serial
    private static final long serialVersionUID = 1L;

    private final UUID id;
    private final long sessionVersion;

    AccountPrincipal(UUID id, String email, String hash, boolean enabled, long sessionVersion) {
        super(email, hash, enabled, true, true, true, List.of(new SimpleGrantedAuthority("ROLE_USER")));
        this.id = id;
        this.sessionVersion = sessionVersion;
    }

    public UUID id() {
        return id;
    }

    public long sessionVersion() {
        return sessionVersion;
    }
}
