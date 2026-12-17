package com.scheduler.kanban.api;

import java.io.IOException;

import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import tools.jackson.databind.ObjectMapper;

@RestControllerAdvice
public class ApiErrors {

    @ExceptionHandler(ApiProblem.class)
    ResponseEntity<ApiProblem.Body> problem(ApiProblem problem) {
        return ResponseEntity.status(problem.status()).body(problem.body());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    ResponseEntity<ApiProblem.Body> validation() {
        return problem(ApiProblem.invalid("INVALID_INPUT", "Check the fields in your request."));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<ApiProblem.Body> oversizedFile() {
        return problem(new ApiProblem(HttpStatus.PAYLOAD_TOO_LARGE, "FILE_TOO_LARGE", "Choose a file of at most 10 MiB."));
    }

    @ExceptionHandler(MultipartException.class)
    ResponseEntity<ApiProblem.Body> incompleteUpload() {
        return problem(new ApiProblem(HttpStatus.BAD_REQUEST, "UPLOAD_INCOMPLETE", "Retry the file upload."));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    ResponseEntity<ApiProblem.Body> malformed() {
        return problem(new ApiProblem(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "The request format is invalid."));
    }

    public static void write(ObjectMapper mapper, HttpServletResponse response,
            HttpStatus status, String code, String message) throws IOException {
        response.setStatus(status.value());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        mapper.writeValue(response.getOutputStream(), new ApiProblem(status, code, message).body());
    }
}
