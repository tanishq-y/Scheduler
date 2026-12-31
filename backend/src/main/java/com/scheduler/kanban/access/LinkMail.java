package com.scheduler.kanban.access;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.function.Supplier;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.mail.MailException;
import org.springframework.mail.MailSendException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import com.scheduler.kanban.api.ApiProblem;

@Service
class LinkMail {

    private static final Logger log = LoggerFactory.getLogger(LinkMail.class);

    private final JavaMailSender mail;
    private final RestClient resend;
    private final String from;
    private final String origin;

    @Autowired
    LinkMail(JavaMailSender mail, @Value("${kanban.mail.from}") String from,
            @Value("${kanban.public-url}") String origin,
            @Value("${kanban.mail.resend-api-key}") String resendApiKey) {
        this(mail, from, origin, resendApiKey, LinkMail::resendBuilder);
    }

    LinkMail(JavaMailSender mail, String from, String origin, String resendApiKey,
            Supplier<RestClient.Builder> clientBuilder) {
        this.mail = mail;
        this.from = from;
        this.origin = origin.replaceFirst("/+$", "");
        this.resend = resendApiKey.isBlank() ? null : clientBuilder.get()
                .baseUrl("https://api.resend.com")
                .defaultHeaders(headers -> headers.setBearerAuth(resendApiKey.strip()))
                .build();
    }

    private static RestClient.Builder resendBuilder() {
        var client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
        var factory = new JdkClientHttpRequestFactory(client);
        factory.setReadTimeout(Duration.ofSeconds(5));
        return RestClient.builder().requestFactory(factory);
    }

    void invitation(AccountLinks.Link link) {
        try {
            send(link, invitationUrl(link), "Your Kanban invitation", "Accept your invitation within 24 hours.");
        } catch (MailException | RestClientException failure) {
            log.warn("Invitation email delivery failed");
            throw new ApiProblem(HttpStatus.SERVICE_UNAVAILABLE, "MAIL_UNAVAILABLE", "The invitation email could not be sent. Try again later.");
        }
    }

    void reset(AccountLinks.Link link) {
        try {
            send(link, linkUrl("reset", link), "Reset your Kanban password", "Use this link within 30 minutes to reset your password.");
        } catch (MailException | RestClientException failure) {
            log.warn("Password reset email delivery failed");
        }
    }

    String invitationUrl(AccountLinks.Link link) {
        return linkUrl("invite", link);
    }

    private String linkUrl(String view, AccountLinks.Link link) {
        return origin + "/?view=" + view + "#token=" + link.token();
    }

    private void send(AccountLinks.Link link, String url, String subject, String instruction) {
        String text = instruction + "\n\n" + url;
        if (resend != null) {
            resend.post().uri("/emails").contentType(MediaType.APPLICATION_JSON)
                    .body(new ResendEmail(from, List.of(link.email()), subject, text))
                    .retrieve().onStatus(status -> !status.is2xxSuccessful(), (request, response) -> {
                        log.warn("Resend rejected a link email with HTTP {}", response.getStatusCode().value());
                        throw new MailSendException("Resend rejected the link email.");
                    }).toBodilessEntity();
            return;
        }
        var message = new SimpleMailMessage();
        message.setFrom(from);
        message.setTo(link.email());
        message.setSubject(subject);
        message.setText(text);
        mail.send(message);
    }

    private record ResendEmail(String from, List<String> to, String subject, String text) {}
}
