FROM node:22-bookworm-slim AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run typecheck && npm run build

FROM eclipse-temurin:21-jdk-jammy AS backend
WORKDIR /src
COPY .mvn/ .mvn/
COPY mvnw ./
COPY backend/ backend/
COPY --from=frontend /src/frontend/dist/ frontend/dist/
RUN sh ./mvnw -B -f backend/pom.xml -DskipTests package

FROM eclipse-temurin:21-jre-jammy
WORKDIR /app
COPY --from=backend /src/backend/target/kanban-0.1.0-SNAPSHOT.jar kanban.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "kanban.jar"]
