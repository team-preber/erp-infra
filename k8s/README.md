# EKS 배포 (erp-prod)

EKS Auto Mode 클러스터 erp-prod(ap-northeast-2)에 ERP 서비스를 배포하는 매니페스트와 Helm 차트.
dev EC2(deploy/compose.yml) 배포와는 따로 동작한다.

## 구성

| 경로 | 내용 |
| --- | --- |
| `cluster/` | 네임스페이스, 프라이빗 서브넷 NodeClass, 앱용과 Redis, Kafka용 NodePool, ALB IngressClass, EBS StorageClass |
| `charts/erp-service/` | 서비스 공통 Helm 차트 (Deployment, Service, HPA, PDB, 선택 ConfigMap) |
| `values/` | 공통 값(`common.yaml`)과 서비스별 값 |
| `ingress/` | ALB Ingress (`/api` → erp-gateway, `/` → erp-web) |
| `middleware/` | Redis, Kafka(각 1개), 토픽 생성 Job, 지표 수집기 |
| `scripts/` | Secret 생성, 서비스 배포, Redis와 Kafka 배포 스크립트 |

## 처음 한 번

```bash
kubectl apply -f k8s/cluster/
k8s/scripts/create-secrets.sh
k8s/scripts/deploy-middleware.sh    # Redis, Kafka. 서비스가 erp-redis Secret을 쓰므로 먼저 실행
```

Secret 값(DB 계정, JWT 키)은 레포에 두지 않고 로컬 파일에서 읽는다. 경로는 스크립트 상단 참고.

## 서비스 배포

```bash
k8s/scripts/deploy.sh user <이미지 태그>
kubectl apply -f k8s/ingress/erp-ingress.yaml
```

discovery(Eureka)는 EKS에 배포하지 않는다. 서비스끼리는 쿠버네티스 Service 이름(예: `http://erp-user:8081`)으로 호출한다.

## Redis, Kafka
### 띄우기

1. 아래를 실행한다. Redis 비밀번호(Secret `erp-redis`)는 없을 때만 무작위로 만들고, 이미 있으면 그대로 쓴다

```bash
kubectl apply -f k8s/cluster/nodepool-erp-stateful.yaml -f k8s/cluster/storageclass-ebs.yaml
k8s/scripts/deploy-middleware.sh
```

2. 서비스를 배포한다. `values/common.yaml`의 `redis.enabled`, `kafka.enabled`가 `true`라 백엔드 서비스에 `REDIS_HOST`, `REDIS_PASSWORD`, `SPRING_KAFKA_BOOTSTRAP_SERVERS`가 들어간다

- 토픽은 `kafka/topics.conf`에서 관리한다. 추가한 뒤 `deploy-middleware.sh`를 다시 실행하면 새 토픽만 만들어진다
- 전용 노드는 taint로 앱 파드를 받지 않고, Redis와 Kafka가 있는 동안 자동 정리되지 않는다. 수명 14일이 지나면 교체되므로 더 오래 쓰려면 교체 시점을 정해 둔다
- NodePool만 만들면 노드가 뜨지 않는다. `deploy-middleware.sh`를 실행해 파드가 생길 때부터 과금된다

### 철거

서비스가 Redis, Kafka 없이 동작하는 버전으로 먼저 되돌리고 `enabled`를 `false`로 바꿔 배포한 뒤 지운다. PVC를 지우면 EBS 디스크와 데이터가 함께 삭제되며 되돌릴 수 없다.

```bash
kubectl delete -f k8s/middleware/
kubectl delete configmap erp-kafka-topics -n erp
kubectl delete secret erp-redis -n erp
kubectl delete pvc data-erp-redis-0 data-erp-kafka-0 -n erp
kubectl get pv,nodeclaims    # 두 디스크와 m7i.large 노드가 사라졌는지 확인
kubectl delete nodepool erp-stateful
```

## 자동 배포 (Jenkins)

| 브랜치 | 이미지 | 배포 대상 |
| --- | --- | --- |
| PR, 그 밖의 브랜치 | 만들지 않음 (빌드와 테스트만) | 없음 |
| `dev` | ECR에 커밋 SHA 12자리 태그로 push | dev EC2 (`deploy/deploy.sh`, SSH) |
| `main` | ECR에 커밋 SHA 12자리 태그로 push | EKS erp-prod (`k8s/scripts/deploy.sh`, helm) |

- 각 서비스 레포의 Jenkinsfile `Deploy EKS` 단계가 erp-infra `main`을 체크아웃해 이 차트로 배포한다. 차트나 values를 바꾸면 erp-infra도 `main`까지 반영해야 운영 배포에 쓰인다
- Jenkins는 인스턴스 역할 `erp-jenkins-role`로 인증한다. EKS Access Entry로 `erp` 네임스페이스에만 Edit 권한이 있고, kubeconfig 생성을 위한 `eks:DescribeCluster`만 IAM에 추가했다
- `deploy.sh`는 helm `--wait --rollback-on-failure`로 새 파드가 5분 안에 준비되지 않으면 이전 릴리스로 되돌리고 빌드를 실패시킨다
- Jenkins 이미지(`jenkins/Dockerfile`)에 AWS CLI, kubectl, helm이 들어 있다. `jenkins/`는 자동 반영되지 않으므로 바뀌면 Jenkins 서버에서 이미지를 다시 빌드한다

## 스케일링 구성

트래픽이 늘면 파드를 늘리고(HPA), 파드가 들어갈 자리가 없으면 노드를 늘린다(EKS Auto Mode). 트래픽이 줄면 반대로 파드를 줄이고 비거나 덜 쓰이는 노드를 정리해 비용을 줄인다.

```
요청 증가 → 파드 CPU 사용률 상승 → HPA가 파드 수 증가
          → 기존 노드에 자리가 없어 파드가 Pending → Auto Mode가 노드 추가 → 파드 배치
요청 감소 → HPA가 2분 뒤 파드 수 감소 → 노드가 비거나 덜 쓰이면 1분 뒤 Auto Mode가 노드 정리
```

### 1. 파드: HPA (`charts/erp-service/templates/hpa.yaml`)

| 항목 | 값 | 이유 |
| --- | --- | --- |
| 지표 | CPU 사용률 (requests 대비) | 백엔드 부하가 대부분 CPU(직렬화, 쿼리 처리)로 나타나고 metrics-server로 바로 측정됨 |
| 목표 | 60% | 목표를 넘으면 늘림. 100%가 아닌 60%로 두어 새 파드가 뜨는 동안(JVM 기동 수십 초) 기존 파드가 버틸 여유를 남김 |
| 백엔드 최소, 최대 | 2, 8 | 최소 2개로 파드 하나가 죽거나 교체돼도 서비스가 유지되고 두 AZ에 하나씩 놓임 |
| web 최소, 최대 | 2, 4 | 정적 파일만 주는 nginx라 부하가 작음 |
| 줄이기 대기 | 120초 | 부하가 잠깐 출렁일 때 파드가 늘었다 줄었다 반복하지 않게 함. 늘리기는 기본값(바로) |

HPA는 `requests`를 기준으로 사용률을 계산하므로 `values.yaml`의 `resources.requests.cpu: 500m`이 기준점이다. 파드 평균 CPU가 300m을 넘으면 늘어난다.

### 2. 파드 크기 (`values.yaml`, `values/common.yaml`)

| 항목 | 값 | 이유 |
| --- | --- | --- |
| CPU requests | 500m | 스케줄러가 노드에 파드를 배치하는 기준이자 HPA 기준 |
| CPU limit | 없음 | 노드에 남는 CPU가 있으면 순간적으로 더 쓰게 해 JVM 기동과 부하 급증을 빨리 넘김 |
| 메모리 requests, limit | 768Mi, 768Mi | 같게 두어 메모리를 보장받고, 다른 파드 때문에 쫓겨나지 않게 함 |
| JVM 힙 | 컨테이너 메모리의 60% (`MaxRAMPercentage=60`) | 나머지는 메타스페이스, 스레드 스택, 다이렉트 메모리 몫. OOM이면 바로 종료해 쿠버네티스가 다시 띄움 |
| DB 커넥션 풀 | 파드당 5 | 파드가 최대(서비스 5개 x 8개)로 늘어도 200개로, RDS db.m7g.large 한도 안 |
| DB 커넥션 대기 | 3초 | Gateway가 10초에 끊은 요청을 계속 기다리지 않고 빨리 버려 밀린 일이 쌓이지 않게 함 |
| Kafka 재시도 | 18회 | 커넥션 대기를 줄인 만큼 늘려, DB가 약 3분 밀려도 메시지가 DLT로 가지 않게 함 |

### 3. 노드: EKS Auto Mode NodePool (`cluster/nodepool-erp-amd64.yaml`, `cluster/nodeclass-private.yaml`)

EKS Auto Mode는 Karpenter를 AWS가 관리해 준다. Pending 파드의 requests를 보고 그 파드들이 들어갈 크기의 인스턴스를 골라 띄운다.

| 항목 | 값 | 이유 |
| --- | --- | --- |
| 아키텍처 | amd64 | Jenkins(x86)에서 빌드한 이미지가 amd64 전용 |
| 구매 방식 | 온디맨드 | 시연 도중 스팟 회수로 노드가 사라지지 않게 함 |
| 인스턴스 | c, m, r 계열 6세대 이상, vCPU 2, 4, 8 | 너무 큰 노드 하나에 몰리지 않게 하고, 파드 수에 맞춰 잘게 늘고 줄게 함 |
| flex 제외 | c7i-flex, c8i-flex, m7i-flex, m8i-flex, r8i-flex | 기준 성능 이상은 제한되는 인스턴스라 부하 시연 결과가 흔들림 |
| 전체 한도 | vCPU 32 | 설정 실수나 무한 증가로 비용이 끝없이 늘지 않게 상한 |
| 정리 | WhenEmptyOrUnderutilized, 1분 | 빈 노드뿐 아니라 덜 쓰이는 노드도 파드를 옮기고 정리해 비용 최소화 |
| 서브넷 | 프라이빗 2개 | 노드는 인터넷에 노출하지 않음. 외부 접속은 ALB, 밖으로 나가는 통신은 NAT |

예를 들어 c6i.large는 할당 가능 CPU가 약 1.78 vCPU라 JVM 서비스 파드(500m)가 3개 들어간다. 파드가 늘어 자리가 없으면 노드가 하나씩 추가된다.

### 4. 줄이거나 교체할 때 서비스를 지키는 장치

| 장치 | 위치 | 역할 |
| --- | --- | --- |
| PDB `maxUnavailable: 1` | `templates/pdb.yaml` | 노드 정리나 교체 때 한 서비스의 파드를 한 번에 하나만 내림 |
| 두 AZ 분산 | `templates/deployment.yaml` topologySpreadConstraints | 같은 서비스 파드를 2a, 2b에 나눠 AZ 하나가 문제여도 유지 |
| readiness 프로브 | `/actuator/health/readiness` | 준비된 파드에만 요청을 보냄 (Service, ALB 모두) |
| liveness 프로브 | 10초마다, 5초 제한, 6번 실패 | 약 1분 동안 응답이 없을 때만 재시작해, 바쁠 뿐인 파드를 재시작하지 않음 |
| startup 프로브 | 최대 3분 | JVM 기동 중에 liveness 실패로 재시작되지 않게 함 |
| preStop 10초, 종료 대기 45초 | `templates/deployment.yaml` | 파드가 내려갈 때 Service와 ALB 대상에서 먼저 빠진 뒤 처리 중인 요청을 마치고 종료 |
| 롤링 업데이트 maxSurge 1, maxUnavailable 0 | `templates/deployment.yaml` | 배포 중에도 파드 수가 줄지 않음 |
| gateway 연결 수명 30초 | erp-gateway `application-k8s.yml` | 연결을 오래 재사용하면 새 파드로 요청이 안 감. 주기적으로 새 연결을 맺어 늘어난 파드에도 요청이 퍼짐 |

### 확인 명령

```bash
kubectl get hpa -n erp -w                 # 서비스별 CPU 사용률과 파드 수
kubectl get nodes -L node.kubernetes.io/instance-type,topology.kubernetes.io/zone -w
kubectl get nodeclaims                    # Auto Mode가 띄운 노드와 이유
kubectl top pods -n erp
```
