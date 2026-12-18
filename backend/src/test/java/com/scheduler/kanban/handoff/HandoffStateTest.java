package com.scheduler.kanban.handoff;

import static com.scheduler.kanban.handoff.HandoffModel.Status.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.scheduler.kanban.handoff.HandoffModel.Status;
import org.junit.jupiter.api.Test;

class HandoffStateTest {
    @Test
    void firstDeadlineAgreementStartsTheHandoffAndLaterAgreementsPreserveReview() {
        assertThat(AWAITING_AGREEMENT.afterDeadlineAgreement()).isEqualTo(IN_PROGRESS);
        assertThat(IN_PROGRESS.afterDeadlineAgreement()).isEqualTo(IN_PROGRESS);
        assertThat(IN_REVIEW.afterDeadlineAgreement()).isEqualTo(IN_REVIEW);
    }

    @Test
    void evidenceCanBeRevisedOnlyAfterAgreementAndBeforeClosure() {
        assertThat(Status.values()).filteredOn(Status::acceptsEvidence).containsExactly(IN_PROGRESS, IN_REVIEW);
        assertThat(Status.values()).filteredOn(Status::open).containsExactly(AWAITING_AGREEMENT, IN_PROGRESS, IN_REVIEW);
    }
}
