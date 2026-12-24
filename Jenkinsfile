/*
 * erp-infra 파이프라인
 * - 브랜치(main, dev), PR: 배포 스크립트(deploy/*.sh, kafka/*.sh) 문법 검사
 * - dev 브랜치: 배포 EC2에 SSH로 접속해 서버의 erp-infra를 이 커밋까지 반영 (deploy/sync.sh)
 *   compose.yml이 바뀌면 바뀐 서비스만 다시 만들고, nginx 설정이 바뀌면 nginx만 다시 만듦
 *   실패하면 서버는 이전 커밋으로 되돌아가고 빌드는 실패
 * - jenkins/ 폴더(Jenkins 서버 자체)는 자동 반영하지 않음
 * - 배포 EC2 주소(APP_HOST)는 Jenkins 전역 환경변수, SSH 키는 erp-app-ssh 자격증명
 */
pipeline {
    agent any

    options {
        timeout(time: 20, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '20'))
        // 반영 도중 끊기면 서버 상태가 어중간해지므로 이전 빌드를 취소하지 않고 순서대로 실행
        disableConcurrentBuilds()
        timestamps()
    }

    stages {
        stage('Validate') {
            steps {
                sh 'for f in deploy/*.sh kafka/*.sh; do bash -n "$f"; done'
            }
        }

        stage('Sync to App Server') {
            when { branch 'dev' }
            steps {
                sshagent(credentials: ['erp-app-ssh']) {
                    // 반영할 커밋의 sync.sh를 꺼내 실행하므로 sync.sh 자체가 바뀐 커밋도 새 내용으로 동작
                    sh "ssh -o StrictHostKeyChecking=accept-new ubuntu@${env.APP_HOST} 'set -e; cd /opt/erp/erp-infra; git fetch -q origin dev; git show ${env.GIT_COMMIT}:deploy/sync.sh > /tmp/erp-sync.sh; bash /tmp/erp-sync.sh ${env.GIT_COMMIT}'"
                }
            }
        }
    }
}
