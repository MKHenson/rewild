FROM gradle:8-jdk21 AS build
WORKDIR /app
COPY . .
RUN gradle buildFatJar --no-daemon

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /app/build/libs/rewild-server-all.jar app.jar
ENV JVM_OPTS="-XX:TieredStopAtLevel=1 -XX:+UseSerialGC -XX:MaxRAMPercentage=75"
RUN java -Xshare:dump \
    && java $JVM_OPTS -XX:ArchiveClassesAtExit=app.jsa -Xlog:cds=error -cp app.jar com.rewild.CdsTrainingKt
EXPOSE 8080
ENTRYPOINT ["sh", "-c", "exec java $JVM_OPTS -XX:SharedArchiveFile=app.jsa -jar app.jar"]
