package com.scheduler.kanban;

import java.util.TimeZone;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class KanbanApplication {

    public static void main(String[] args) {
        // The PostgreSQL driver sends the JVM default time zone when it connects.
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
        SpringApplication.run(KanbanApplication.class, args);
    }
}
