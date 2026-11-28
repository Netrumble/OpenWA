{{- define "openwa.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "openwa.fullname" -}}
{{- if contains .Chart.Name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{- define "openwa.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "openwa.labels" -}}
helm.sh/chart: {{ include "openwa.chart" . }}
{{ include "openwa.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "openwa.selectorLabels" -}}
app.kubernetes.io/name: {{ include "openwa.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "openwa.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "openwa.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "openwa.secretName" -}}
{{- if .Values.existingSecret }}
{{- .Values.existingSecret }}
{{- else }}
{{- include "openwa.fullname" . }}
{{- end }}
{{- end }}

{{/*
An env/secretEnv value as a quoted string. A values file hands an unquoted number to the template as
a float64, and `quote` prints one of a million or more in exponent form ("5.24288e+07"), which the app
rejects or misreads. Whole numbers are printed as integers; anything else is quoted as given.
*/}}
{{- define "openwa.envValue" -}}
{{- if and (kindIs "float64" .) (eq . (floor .)) -}}
{{- . | int64 | quote -}}
{{- else -}}
{{- . | quote -}}
{{- end -}}
{{- end }}

{{/*
SSRF_ALLOWED_HOSTS as the ConfigMap writes it: the entries of env.SSRF_ALLOWED_HOSTS, then ssrf.allowedHosts, then
".svc.<clusterDomain>" when ssrf.allowClusterServices is on, trimmed, blanks dropped and each entry kept once in the
order first seen. Empty when there is nothing, so the default render carries no key at all.
*/}}
{{- define "openwa.ssrfAllowedHosts" -}}
{{- $out := list -}}
{{- $env := .Values.env | default dict -}}
{{- $ssrf := .Values.ssrf | default dict -}}
{{- $entries := splitList "," (toString (get $env "SSRF_ALLOWED_HOSTS")) -}}
{{- range ($ssrf.allowedHosts | default list) }}{{ $entries = append $entries (toString .) }}{{ end -}}
{{- if $ssrf.allowClusterServices -}}
{{- $entries = append $entries (printf ".svc.%s" (.Values.clusterDomain | default "cluster.local")) -}}
{{- end -}}
{{- range $entries }}
{{- $h := trim . }}
{{- if and $h (not (has $h $out)) }}{{ $out = append $out $h }}{{ end }}
{{- end -}}
{{- join "," $out -}}
{{- end }}
