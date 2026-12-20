package com.scheduler.kanban.handoff;

import java.net.URI;
import java.time.Duration;

import com.scheduler.kanban.api.ApiProblem;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.S3Exception;

@Component
class PrivateObjects implements AutoCloseable {
    private static final Logger LOG = LoggerFactory.getLogger(PrivateObjects.class);
    private final S3Client client;
    private final String bucket;
    private final boolean createBucket;
    private final boolean customEndpoint;
    private final boolean explicitCredentials;
    private boolean bucketReady;

    PrivateObjects(@Value("${KANBAN_STORAGE_ENDPOINT:}") String endpoint,
            @Value("${KANBAN_STORAGE_ACCESS_KEY:}") String accessKey,
            @Value("${KANBAN_STORAGE_SECRET_KEY:}") String secretKey,
            @Value("${KANBAN_STORAGE_BUCKET:kanban-files}") String bucket,
            @Value("${KANBAN_STORAGE_REGION:us-east-1}") String region,
            @Value("${KANBAN_STORAGE_PATH_STYLE:true}") boolean pathStyle,
            @Value("${KANBAN_STORAGE_CREATE_BUCKET:false}") boolean createBucket) {
        this.customEndpoint = !endpoint.isBlank();
        this.explicitCredentials = !accessKey.isBlank();
        var builder = S3Client.builder().region(Region.of(region))
                .overrideConfiguration(config -> config.apiCallTimeout(Duration.ofSeconds(25))
                        .apiCallAttemptTimeout(Duration.ofSeconds(10)));
        if (customEndpoint) builder.endpointOverride(URI.create(endpoint)).forcePathStyle(pathStyle);
        if (explicitCredentials) builder.credentialsProvider(StaticCredentialsProvider.create(
                AwsBasicCredentials.create(accessKey, secretKey)));
        this.client = builder.build();
        this.bucket = bucket;
        this.createBucket = createBucket;
    }

    void put(String key, String type, byte[] bytes) {
        try {
            prepareBucket();
            client.putObject(request -> request.bucket(bucket).key(key).contentType(type), RequestBody.fromBytes(bytes));
        } catch (SdkException failure) {
            throw unavailable("write", failure);
        }
    }

    byte[] get(String key) {
        try {
            return client.getObjectAsBytes(request -> request.bucket(bucket).key(key)).asByteArray();
        } catch (SdkException failure) {
            throw unavailable("read", failure);
        }
    }

    void delete(String key) {
        try {
            client.deleteObject(request -> request.bucket(bucket).key(key));
        } catch (S3Exception failure) {
            if (failure.statusCode() != 404) throw unavailable("delete", failure);
        } catch (SdkException failure) {
            throw unavailable("delete", failure);
        }
    }

    private synchronized void prepareBucket() {
        if (!createBucket || bucketReady) return;
        try {
            client.headBucket(request -> request.bucket(bucket));
        } catch (S3Exception failure) {
            if (failure.statusCode() != 404) throw failure;
            try {
                client.createBucket(request -> request.bucket(bucket));
            } catch (S3Exception createFailure) {
                if (!"BucketAlreadyOwnedByYou".equals(createFailure.awsErrorDetails().errorCode())) throw createFailure;
            }
        }
        bucketReady = true;
    }

    private ApiProblem unavailable(String operation, SdkException failure) {
        var problem = new ApiProblem(HttpStatus.SERVICE_UNAVAILABLE, "STORAGE_UNAVAILABLE", "File storage is temporarily unavailable.");
        var cause = NestedExceptionUtils.getMostSpecificCause(failure);
        LOG.warn("Private object storage {} failed (requestId={}, sdkError={}, cause={}, httpStatus={}, customEndpoint={}, explicitCredentials={})",
                operation, problem.body().requestId(), failure.getClass().getSimpleName(),
                cause.getClass().getSimpleName(),
                failure instanceof S3Exception response ? response.statusCode() : null, customEndpoint, explicitCredentials);
        return problem;
    }

    @Override
    public void close() {
        client.close();
    }
}
