# Dev EC2 Kafka 및 Redis

Dev는 기존 Docker Compose 네트워크에 단일 Kafka KRaft 브로커와 Redis 인스턴스를 둔다. 서비스는 `kafka:9092`, `redis:6379`로 연결하며 두 포트 모두 호스트에 공개하지 않는다. Kafka는 Dev 내부 네트워크 전용 PLAINTEXT이고, Redis는 비밀번호로 인증한다. EKS 운영 구성에는 이 설정을 사용하지 않는다.

## 최초 배포 준비

`dev` 머지 시 Jenkins가 `sync.sh`를 호출하므로, 머지 **전에** 배포 EC2의 `/opt/erp/erp-infra/deploy/.env`에 `REDIS_PASSWORD`를 추가해야 한다. 비밀번호는 Git에 저장하지 않는다.

```bash
cd /opt/erp/erp-infra/deploy
# 기존 REDIS_PASSWORD 항목이 없다면 최초 한 번만 실행한다.
grep -q '^REDIS_PASSWORD=' .env || printf '\nREDIS_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env
chmod 600 .env
```

이미 빈 `REDIS_PASSWORD=` 항목이 있다면 안전한 랜덤 비밀번호로 채운다. 값을 변경하면 Redis와 클라이언트를 함께 재배포해야 한다.

새 컨테이너의 리소스 제한은 Kafka 1코어/1GiB, Redis 0.5코어/512MiB다. Kafka 로그는 파티션당 약 256MB로 제한한다. 기존 애플리케이션 컨테이너와 OS에 필요한 여유 메모리 및 Kafka 로그 디스크 공간을 배포 전에 확인한다.

## 상태 확인

Compose가 반영된 뒤 필요한 경우 다음 명령으로 기동 및 확인할 수 있다.

```bash
docker compose up -d --wait kafka redis
docker compose run --rm kafka-init
docker compose ps kafka redis
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --list
docker compose exec redis redis-cli ping
```

Kafka는 자동 토픽 생성을 비활성화했다. 토픽은 `kafka/topics.conf`에서 관리하고, `compose.yml`이나 `kafka/` 변경이 `dev`에 머지되면 `sync.sh`가 `kafka-init`을 실행해 없는 토픽과 같은 파티션 수의 `-dlt` 토픽을 생성한다. 이미 있는 토픽의 파티션 수와 설정은 바꾸지 않으며, 정의에서 지운 토픽도 삭제하지 않는다.

두 컨테이너는 각각 `kafka-data`, `redis-data` 볼륨을 사용한다. 기존 DB 볼륨까지 삭제하는 `docker compose down -v`는 실행하지 않는다.

Redis는 AOF `everysec`와 `maxmemory 256mb`, `noeviction` 정책을 사용한다. 단일 인스턴스와 AOF는 고가용성이나 완전한 데이터 무손실을 보장하지 않는다.
