{{- define "erp-service.name" -}}
{{- required "name 값이 필요합니다" .Values.name -}}
{{- end -}}

{{- define "erp-service.labels" -}}
app.kubernetes.io/name: {{ include "erp-service.name" . }}
app.kubernetes.io/part-of: erp
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{- define "erp-service.selectorLabels" -}}
app.kubernetes.io/name: {{ include "erp-service.name" . }}
{{- end -}}

{{- define "erp-service.image" -}}
{{- $repo := default .Values.name .Values.image.repository -}}
{{- $tag := required "image.tag 값이 필요합니다" .Values.image.tag -}}
{{- if .Values.image.registry -}}
{{ .Values.image.registry }}/{{ $repo }}:{{ $tag }}
{{- else -}}
{{ $repo }}:{{ $tag }}
{{- end -}}
{{- end -}}
