# EKS 배포 (erp-prod)

EKS Auto Mode 클러스터 erp-prod(ap-northeast-2)에 ERP 서비스를 배포하는 매니페스트와 Helm 차트.
dev EC2(deploy/compose.yml) 배포와는 따로 동작한다.

## 구성

| 경로 | 내용 |
| --- | --- |
| `cluster/` | 네임스페이스, 프라이빗 서브넷 NodeClass, amd64 NodePool, ALB IngressClass |
| `charts/erp-service/` | 서비스 공통 Helm 차트 (Deployment, Service, HPA, PDB, 선택 ConfigMap) |
| `values/` | 공통 값(`common.yaml`)과 서비스별 값 |
| `ingress/` | ALB Ingress (`/api` → erp-gateway, `/` → erp-web) |
| `scripts/` | Secret 생성, 서비스 배포 스크립트 |

## 처음 한 번

```bash
kubectl apply -f k8s/cluster/
k8s/scripts/create-secrets.sh
```

Secret 값(DB 계정, JWT 키)은 레포에 두지 않고 로컬 파일에서 읽는다. 경로는 스크립트 상단 참고.

## 서비스 배포

```bash
k8s/scripts/deploy.sh user <이미지 태그>
kubectl apply -f k8s/ingress/erp-ingress.yaml
```

discovery(Eureka)는 EKS에 배포하지 않는다. 서비스끼리는 쿠버네티스 Service 이름(예: `http://erp-user:8081`)으로 호출한다.
