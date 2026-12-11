FROM ghcr.io/actions/actions-runner:2.339.0@sha256:10b27a808cadac719f97ba54e0aad3f97de2809fae33a9d7c0e7173147952359 AS runner
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

RUN apt-get update \
    && apt-get install -y --no-install-recommends git libicu74 libkrb5-3 liblttng-ust1t64 libssl3t64 lsb-release \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o pwuser -g pwuser /opt/actions-runner /opt/hostedtoolcache

COPY --from=runner --chown=pwuser:pwuser /home/runner /opt/actions-runner
ENV HOME=/home/pwuser AGENT_TOOLSDIRECTORY=/opt/hostedtoolcache ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT=1
WORKDIR /opt/actions-runner
USER pwuser

# 首次安装先由管理员注册，再让 Runner 接收作业。
ENTRYPOINT ["sh", "-c", "until test -s .runner && test -s .credentials; do sleep 1; done; exec ./run.sh"]
