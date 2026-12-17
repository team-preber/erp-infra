FROM jenkins/jenkins:lts-jdk21

# Docker CLI와 ECR 로그인 도우미 설치를 위한 root 권한 부여
USER root

# 설치와 apt 캐시 정리를 한 RUN 안에서 끝내 레이어에 캐시를 잔존시키지 않도록
# amazon-ecr-credential-helper: 인스턴스 IAM 역할로 ECR 로그인 (토큰을 파일에 저장하지 않도록)
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl amazon-ecr-credential-helper \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && chmod a+r /etc/apt/keyrings/docker.asc \
 && printf 'Types: deb\nURIs: https://download.docker.com/linux/debian\nSuites: %s\nComponents: stable\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/docker.asc\n' \
      "$(. /etc/os-release && echo "$VERSION_CODENAME")" "$(dpkg --print-architecture)" \
      > /etc/apt/sources.list.d/docker.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin \
 && rm -rf /var/lib/apt/lists/*

# 서비스 빌드용 JDK 25: 공식 Temurin 이미지에서 JDK 디렉터리만 복사
# /usr/lib/jvm 아래에 두면 Gradle toolchain이 자동으로 탐지
COPY --from=eclipse-temurin:25-jdk /opt/java/openjdk /usr/lib/jvm/temurin-25-jdk

# Docker CLI 설정: ECR 주소에만 credential helper를 연결 (Docker Hub 등은 기존 동작 유지)
# jenkins_home은 이미 만들어진 볼륨이라 그 아래에 넣으면 반영되지 않으므로 별도 경로 사용
# 계정 ID가 레포에 남지 않도록 빌드 인자로 받음
ARG ECR_REGISTRY
RUN test -n "$ECR_REGISTRY" \
 && mkdir -p /etc/docker-jenkins \
 && printf '{\n  "credHelpers": {\n    "%s": "ecr-login"\n  }\n}\n' "$ECR_REGISTRY" > /etc/docker-jenkins/config.json \
 && chown -R jenkins:jenkins /etc/docker-jenkins
ENV DOCKER_CONFIG=/etc/docker-jenkins

# 실행은 일반 사용자로 진행
USER jenkins
