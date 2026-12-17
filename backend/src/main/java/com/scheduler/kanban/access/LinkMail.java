package com.scheduler.kanban.access;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;

import com.scheduler.kanban.api.ApiProblem;

@Service
class LinkMail {

    private static final Logger log = LoggerFactory.getLogger(LinkMail.class);

    private final JavaMailSender mail;
    private final String from;
    private final String origin;

    LinkMail(JavaMailSender mail, @Value("${kanban.mail.from}") String from,
            @Value("${kanban.public-url}") String origin) {
        this.mail = mail;
        this.from = from;
        this.origin = origin.replaceFirst("/+$", "");
    }

    void invitation(AccountLinks.Link link) {
        try {
            send(link, "invite", "Your Kanban invitation", "Accept your invitation within 24 hours.");
        } catch (MailException failure) {
            log.warn("Invitation email delivery failed");
            throw new ApiProblem(HttpStatus.SERVICE_UNAVAILABLE, "MAIL_UNAVAILABLE", "The invitation email could not be sent. Try again later.");
        }
    }

    void reset(AccountLinks.Link link) {
        try {
            send(link, "reset", "Reset your Kanban password", "Use this link within 30 minutes to reset your password.");
        } catch (MailException failure) {
            log.warn("Password reset email delivery failed");
        }
    }

    private void send(AccountLinks.Link link, String view, String subject, String instruction) {
        var message = new SimpleMailMessage();
        message.setFrom(from);
        message.setTo(link.email());
        message.setSubject(subject);
        message.setText(instruction + "\n\n" + origin + "/?view=" + view + "#token=" + link.token());
        mail.send(message);
    }
}
