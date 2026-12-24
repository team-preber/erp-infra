#!/usr/bin/env python3
"""공개 대시보드에 환경(ec2, eks) 선택 변수를 넣고 모든 쿼리를 그 환경으로 거름

사용법: add-env.py <대시보드.json>... (파일을 직접 고침. fetch-dashboards.sh가 받은 직후 실행)
"""
import json
import re
import sys

ENV = 'env="$env"'
VARIABLE = {
    "name": "env", "label": "환경", "type": "custom", "query": "ec2,eks",
    "current": {"selected": True, "text": "ec2", "value": "ec2"},
    "options": [{"selected": True, "text": "ec2", "value": "ec2"}, {"selected": False, "text": "eks", "value": "eks"}],
    "hide": 0, "includeAll": False, "multi": False, "skipUrlSync": False,
}
# 원본 그대로는 환경을 거를 수 없거나 소비하는 앱이 없으면 목록이 비는 변수
REPLACED_QUERIES = {
    "label_values(application)": "label_values(jvm_memory_used_bytes, application)",
    "label_values(kafka_consumergroup_current_offset, job)": "label_values(kafka_topic_partition_current_offset, job)",
    'label_values(kafka_consumergroup_current_offset{job=~"$job"}, instance)':
        'label_values(kafka_topic_partition_current_offset{job=~"$job"}, instance)',
}


def filter_expr(expr):
    # ${변수}의 중괄호는 건드리지 않음
    return re.sub(r"(?<!\$)\{", "{" + ENV + ",", expr)


def filter_variable(query):
    query = REPLACED_QUERIES.get(query, query)
    if re.search(r"(?<!\$)\{", query):
        return filter_expr(query)
    return re.sub(r"^label_values\(\s*(\w+)\s*,", r"label_values(\1{" + ENV + "},", query)


def filter_targets(node):
    if isinstance(node, dict):
        return {k: filter_expr(v) if k == "expr" and isinstance(v, str) else filter_targets(v) for k, v in node.items()}
    return [filter_targets(v) for v in node] if isinstance(node, list) else node


def add_env(path):
    with open(path, encoding="utf-8") as file:
        dashboard = filter_targets(json.load(file))
    variables = dashboard["templating"]["list"]
    if any(v["name"] == "env" for v in variables):
        sys.exit(f"이미 env 변수가 있습니다: {path}")
    for variable in variables:
        if variable["type"] != "query":
            continue
        query = variable["query"]
        if isinstance(query, dict):
            query["query"] = filter_variable(query["query"])
        else:
            variable["query"] = filter_variable(query)
        if "definition" in variable:
            variable["definition"] = filter_variable(variable["definition"])
        variable["refresh"] = variable.get("refresh") or 1
    variables.insert(0, VARIABLE)
    with open(path, "w", encoding="utf-8") as file:
        json.dump(dashboard, file, ensure_ascii=False, indent=2)
        file.write("\n")


for dashboard_path in sys.argv[1:]:
    add_env(dashboard_path)
