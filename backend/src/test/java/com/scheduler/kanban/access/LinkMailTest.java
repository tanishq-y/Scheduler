package com.scheduler.kanban.access;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import com.scheduler.kanban.api.ApiProblem;

class LinkMailTest {

    private static final String FROM = "Scheduler <no-reply@mail.example.test>";
    private static final String ORIGIN = "https://scheduler.example.test";
    private static final String ENDPOINT = "https://api.resend.com/emails";
    private static final AccountLinks.Link LINK = new AccountLinks.Link("member@example.test", "test-token");

    @Test
    void sendsInvitationAndResetOverHttpsWithThePublicLinks() {
        var smtp = mock(JavaMailSender.class);
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        var mail = new LinkMail(smtp, FROM, ORIGIN + "/", "re_test", () -> builder);

        expectEmail(server, "Your Kanban invitation",
                "Accept your invitation within 24 hours.\n\n" + ORIGIN + "/?view=invite#token=test-token");
        expectEmail(server, "Reset your Kanban password",
                "Use this link within 30 minutes to reset your password.\n\n" + ORIGIN + "/?view=reset#token=test-token");

        mail.invitation(LINK);
        mail.reset(LINK);

        server.verify();
        verifyNoInteractions(smtp);
    }

    @Test
    void keepsTheExistingFailureBehaviorWhenResendRejectsMail() {
        var smtp = mock(JavaMailSender.class);
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        var mail = new LinkMail(smtp, FROM, ORIGIN, "re_test", () -> builder);

        server.expect(requestTo(ENDPOINT)).andRespond(withStatus(HttpStatus.FORBIDDEN));
        server.expect(requestTo(ENDPOINT)).andRespond(withStatus(HttpStatus.FORBIDDEN));

        assertEquals("MAIL_UNAVAILABLE", assertThrows(ApiProblem.class, () -> mail.invitation(LINK)).body().code());
        assertDoesNotThrow(() -> mail.reset(LINK));

        server.verify();
        verifyNoInteractions(smtp);
    }

    @Test
    void usesSmtpWhenTheResendKeyIsAbsent() {
        var smtp = mock(JavaMailSender.class);
        var mail = new LinkMail(smtp, FROM, ORIGIN, "");
        var expected = new SimpleMailMessage();
        expected.setFrom(FROM);
        expected.setTo(LINK.email());
        expected.setSubject("Your Kanban invitation");
        expected.setText("Accept your invitation within 24 hours.\n\n" + ORIGIN + "/?view=invite#token=test-token");

        mail.invitation(LINK);

        verify(smtp).send(expected);
    }

    private void expectEmail(MockRestServiceServer server, String subject, String body) {
        server.expect(requestTo(ENDPOINT))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("Authorization", "Bearer re_test"))
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.from").value(FROM))
                .andExpect(jsonPath("$.to[0]").value(LINK.email()))
                .andExpect(jsonPath("$.subject").value(subject))
                .andExpect(jsonPath("$.text").value(body))
                .andRespond(withSuccess("{\"id\":\"sent\"}", MediaType.APPLICATION_JSON));
    }
}
