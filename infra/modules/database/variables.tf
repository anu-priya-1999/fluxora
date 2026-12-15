variable "name_prefix" {
  description = "Resource naming prefix."
  type        = string
}

variable "db_subnet_ids" {
  description = "Isolated private subnet IDs for the DB subnet group."
  type        = list(string)
}

variable "database_security_group_id" {
  description = "Security Group ID for RDS PostgreSQL."
  type        = string
}

variable "engine_version" {
  description = "RDS PostgreSQL 18 engine version (must be reverified against target AWS region post-Step-96 before provisioning)."
  type        = string

  validation {
    condition     = can(regex("^18(\\.[0-9]+)?$", var.engine_version))
    error_message = "engine_version must target PostgreSQL 18 (e.g., 18.7)."
  }
}

variable "instance_class" {
  description = "RDS primary instance class."
  type        = string
}

variable "replica_instance_class" {
  description = "RDS read replica instance class."
  type        = string
  default     = "db.t4g.small"
}

variable "allocated_storage" {
  description = "Initial allocated storage in GiB."
  type        = number
  default     = 20
}

variable "max_allocated_storage" {
  description = "Maximum autoscaled storage in GiB."
  type        = number
  default     = 100
}

variable "db_name" {
  description = "Initial database name."
  type        = string
  default     = "fluxora"
}

variable "master_username" {
  description = "RDS master administrator username (runtime apps use least-privilege fluxora_app/fluxora_worker/fluxora_read_replica roles)."
  type        = string
  default     = "fluxora_admin"
}

variable "multi_az" {
  description = "Enable Multi-AZ deployment."
  type        = bool
}

variable "create_read_replica" {
  description = "Whether to provision an RDS read replica for READ_REPLICA_DATABASE_URL."
  type        = bool
}

variable "backup_retention_period" {
  description = "Automated backup retention period in days."
  type        = number
  default     = 14
}

variable "kms_key_arn" {
  description = "Externally supplied KMS CMK ARN for RDS storage and Secrets Manager master password encryption."
  type        = string
  default     = null
}

variable "deletion_protection" {
  description = "Enable RDS deletion protection."
  type        = bool
  default     = true
}

variable "skip_final_snapshot" {
  description = "Skip final snapshot on destroy (true only for ephemeral staging)."
  type        = bool
  default     = false
}

variable "enable_performance_insights" {
  description = "Enable RDS Performance Insights."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
