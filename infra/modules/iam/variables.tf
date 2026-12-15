variable "name_prefix" {
  description = "Resource naming prefix (e.g., fluxora-staging or fluxora-prod)."
  type        = string
}

variable "aws_region" {
  description = "Target AWS region."
  type        = string
}

variable "aws_account_id" {
  description = "Explicit 12-digit AWS account ID."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit numeric AWS account ID."
  }
}

variable "ecs_cluster_name" {
  description = "ECS cluster name for Broker RunTask/DescribeTasks/StopTask scoping."
  type        = string
}

variable "analysis_task_family" {
  description = "ECS task definition family name for the untrusted analysis task."
  type        = string
}

variable "ecr_repository_arns" {
  description = "List of Fluxora ECR repository ARNs allowed for image pulls."
  type        = list(string)
}

variable "snapshots_bucket_arn" {
  description = "ARN of the Fluxora snapshots S3 bucket."
  type        = string
}

variable "dr_backups_bucket_arn" {
  description = "ARN of the Fluxora DR backups S3 bucket."
  type        = string
}

variable "kms_key_arn" {
  description = "Optional externally supplied KMS CMK ARN for envelope encryption and S3/Secrets decryption (never created before Step 96)."
  type        = string
  default     = null
}

variable "api_secret_arns" {
  description = "Optional list of Secrets Manager secret ARNs accessible to the API service."
  type        = list(string)
  default     = []
}

variable "worker_secret_arns" {
  description = "Optional list of Secrets Manager secret ARNs accessible to trusted worker services."
  type        = list(string)
  default     = []
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
