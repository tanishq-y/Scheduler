package com.scheduler.kanban.api;

import java.util.UUID;

import org.springframework.http.HttpStatus;

public final class ApiProblem extends RuntimeException {

    private final HttpStatus status;
    private final String code;
    private final UUID requestId = UUID.randomUUID();

    public ApiProblem(HttpStatus status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public static ApiProblem missing() {
        return new ApiProblem(HttpStatus.NOT_FOUND, "NOT_FOUND", "This resource is unavailable.");
    }

    public static ApiProblem forbidden() {
        return new ApiProblem(HttpStatus.FORBIDDEN, "FORBIDDEN", "You do not have permission to do that.");
    }

    public static ApiProblem conflict(String code, String message) {
        return new ApiProblem(HttpStatus.CONFLICT, code, message);
    }

    public static ApiProblem invalid(String code, String message) {
        return new ApiProblem(HttpStatus.UNPROCESSABLE_CONTENT, code, message);
    }

    HttpStatus status() {
        return status;
    }

    public Body body() {
        return new Body(code, getMessage(), requestId.toString());
    }

    public record Body(String code, String message, String requestId) {}
}
