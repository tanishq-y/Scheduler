package com.scheduler.kanban.access;

import java.io.IOException;
import java.time.Duration;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.scheduler.kanban.api.ApiErrors;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.authentication.dao.DaoAuthenticationProvider;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.access.intercept.AuthorizationFilter;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.authentication.logout.SecurityContextLogoutHandler;
import org.springframework.security.web.csrf.CsrfException;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.ObjectMapper;

@Configuration
class IdentitySecurity {

    private static final String REGISTRATIONS = "/api/v1/registrations";
    private static final String RECOVERY_RESET = "/api/v1/account/recover";
    private static final String RECOVERY_ROTATE = "/api/v1/account/recovery-code";
    private static final Set<String> PUBLIC_COMMANDS = Set.of("/api/v1/session", "/api/v1/invitations/accept",
            "/api/v1/password-resets", "/api/v1/password-resets/confirm", REGISTRATIONS, RECOVERY_RESET);

    @Bean
    PasswordEncoder passwordEncoder() {
        return PasswordEncoderFactories.createDelegatingPasswordEncoder();
    }

    @Bean
    UserDetailsService userDetailsService(JdbcClient jdbc) {
        return login -> jdbc.sql("""
                SELECT id, email_normalized, password_hash, status, session_version
                FROM users WHERE email_normalized = :email
                """).param("email", AccountLinks.normalizeLogin(login))
                .query((rs, row) -> new AccountPrincipal(rs.getObject("id", UUID.class),
                        rs.getString("email_normalized"), rs.getString("password_hash"),
                        "ACTIVE".equals(rs.getString("status")), rs.getLong("session_version")))
                .optional().orElseThrow(() -> new UsernameNotFoundException("Account unavailable"));
    }

    @Bean
    SecurityFilterChain security(HttpSecurity http, JdbcClient jdbc, UserDetailsService users,
            PasswordEncoder passwords, ObjectMapper json,
            @Value("${kanban.auth.sign-in-attempt-limit:20}") int signInAttemptLimit) throws Exception {
        var accounts = new DaoAuthenticationProvider(users);
        accounts.setPasswordEncoder(passwords);

        return http
                .authenticationProvider(accounts)
                .requestCache(AbstractHttpConfigurer::disable)
                .authorizeHttpRequests(routes -> routes
                        .requestMatchers("/", "/index.html", "/assets/**", "/actuator/health/**", "/error").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/v1/csrf").permitAll()
                        .requestMatchers(HttpMethod.POST, PUBLIC_COMMANDS.toArray(String[]::new)).permitAll()
                        .anyRequest().authenticated())
                .formLogin(form -> form.loginPage("/").loginProcessingUrl("/api/v1/session")
                        .usernameParameter("email")
                        .successHandler((request, response, authentication) -> response.setStatus(204))
                        .failureHandler((request, response, error) -> ApiErrors.write(json, response,
                                HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "The sign-in name or password is incorrect.")))
                .logout(logout -> logout.logoutUrl("/api/v1/session/logout")
                        .logoutSuccessHandler((request, response, authentication) -> response.setStatus(204)))
                .exceptionHandling(errors -> errors
                        .authenticationEntryPoint((request, response, error) -> unauthorized(json, response))
                        .accessDeniedHandler((request, response, error) -> {
                            if (error instanceof CsrfException) {
                                ApiErrors.write(json, response, HttpStatus.FORBIDDEN, "CSRF_REQUIRED",
                                        "Reload this page and try again.");
                            } else {
                                ApiErrors.write(json, response, HttpStatus.FORBIDDEN, "FORBIDDEN",
                                        "You do not have permission to do that.");
                            }
                        }))
                .addFilterBefore(new AttemptLimit(json, signInAttemptLimit), UsernamePasswordAuthenticationFilter.class)
                .addFilterBefore(new SessionVersion(jdbc, json), AuthorizationFilter.class)
                .build();
    }

    private static void unauthorized(ObjectMapper json, HttpServletResponse response) throws IOException {
        ApiErrors.write(json, response, HttpStatus.UNAUTHORIZED, "SIGN_IN_REQUIRED", "Sign in to continue.");
    }

    private static final class AttemptLimit extends OncePerRequestFilter {
        private static final Duration WINDOW = Duration.ofMinutes(5);
        private static final int LINK_LIMIT = 20;
        private static final int ACCOUNT_CHANGE_LIMIT = 5;
        private final Cache<String, AtomicInteger> attempts = Caffeine.newBuilder()
                .maximumSize(8192).expireAfterWrite(WINDOW).build();
        private final ObjectMapper json;
        private final int signInLimit;

        AttemptLimit(ObjectMapper json, int signInLimit) {
            this.json = json;
            this.signInLimit = signInLimit;
        }

        @Override
        protected boolean shouldNotFilter(HttpServletRequest request) {
            String path = request.getServletPath();
            return !"POST".equals(request.getMethod()) || !(PUBLIC_COMMANDS.contains(path) || RECOVERY_ROTATE.equals(path));
        }

        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws ServletException, IOException {
            String path = request.getServletPath();
            String key = request.getRemoteAddr() + ":" + path;
            int limit = switch (path) {
                case "/api/v1/session" -> signInLimit;
                case REGISTRATIONS, RECOVERY_RESET, RECOVERY_ROTATE -> ACCOUNT_CHANGE_LIMIT;
                default -> LINK_LIMIT;
            };
            if (attempts.get(key, ignored -> new AtomicInteger()).incrementAndGet() > limit) {
                response.setHeader(HttpHeaders.RETRY_AFTER, Long.toString(WINDOW.toSeconds()));
                ApiErrors.write(json, response, HttpStatus.TOO_MANY_REQUESTS, "TRY_LATER",
                        "Too many attempts. Wait a few minutes and try again.");
                return;
            }
            chain.doFilter(request, response);
        }
    }

    private static final class SessionVersion extends OncePerRequestFilter {
        private final JdbcClient jdbc;
        private final ObjectMapper json;
        private final SecurityContextLogoutHandler logout = new SecurityContextLogoutHandler();

        SessionVersion(JdbcClient jdbc, ObjectMapper json) {
            this.jdbc = jdbc;
            this.json = json;
        }

        @Override
        protected boolean shouldNotFilter(HttpServletRequest request) {
            return !request.getServletPath().startsWith("/api/v1/");
        }

        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws ServletException, IOException {
            Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
            if (authentication != null && authentication.getPrincipal() instanceof AccountPrincipal account) {
                boolean current = jdbc.sql("""
                        SELECT EXISTS (SELECT 1 FROM users WHERE id = :id AND status = 'ACTIVE'
                            AND session_version = :version)
                        """).param("id", account.id()).param("version", account.sessionVersion())
                        .query(Boolean.class).single();
                if (!current) {
                    logout.logout(request, response, authentication);
                    unauthorized(json, response);
                    return;
                }
            }
            chain.doFilter(request, response);
        }
    }
}
