package com.scheduler.kanban.handoff;

import java.util.List;
import java.util.UUID;

import com.scheduler.kanban.access.AccountPrincipal;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/cards/{card}/handoff-gates")
class CardGateController {
    private final CardGates gates;

    CardGateController(CardGates gates) {
        this.gates = gates;
    }

    @GetMapping
    CardGates.GateList list(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card) {
        return gates.list(actor.id(), card);
    }

    @GetMapping("/candidates")
    List<CardGates.Candidate> candidates(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card,
            @RequestParam(required = false) UUID replacing) {
        return gates.candidates(actor.id(), card, replacing);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void attach(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @Valid @RequestBody Attach body) {
        gates.attach(actor.id(), card, body.handoffId());
    }

    @PostMapping("/{gate}/waive")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void waive(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @PathVariable UUID gate,
            @Valid @RequestBody Waiver body) {
        gates.resolve(actor.id(), card, gate, null, body.reason());
    }

    @PostMapping("/{gate}/replace")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void replace(@AuthenticationPrincipal AccountPrincipal actor, @PathVariable UUID card, @PathVariable UUID gate,
            @Valid @RequestBody Replacement body) {
        gates.resolve(actor.id(), card, gate, body.handoffId(), body.reason());
    }

    record Attach(@NotNull UUID handoffId) {}
    record Waiver(@NotBlank @Size(max = 1000) String reason) {}
    record Replacement(@NotNull UUID handoffId, @NotBlank @Size(max = 1000) String reason) {}
}
