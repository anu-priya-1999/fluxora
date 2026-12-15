variable "name_prefix" {
  description = "Resource naming prefix."
  type        = string
}

variable "db_subnet_ids" {
  description = "Isolated private subnet IDs for ElastiCache."
  type        = list(string)
}

variable "cache_security_group_id" {
  description = "Security Group ID for ElastiCache Valkey."
  type        = string
}

variable "engine_version" {
  description = "ElastiCache Valkey engine version (explicitly passed by environment; reverify post-Step-96 before provisioning)."
  type        = string
}

variable "parameter_group_family" {
  description = "ElastiCache Valkey parameter group family matching engine_version (e.g., valkey8)."
  type        = string
}

variable "node_type" {
  description = "ElastiCache node type."
  type        = string
}

variable "num_cache_clusters" {
  description = "Number of cache clusters (1 for staging, 2+ for production Multi-AZ)."
  type        = number
}

variable "automatic_failover_enabled" {
  description = "Enable automatic failover across AZs."
  type        = bool
}

variable "multi_az_enabled" {
  description = "Enable Multi-AZ for ElastiCache Valkey."
  type        = bool
}

variable "kms_key_arn" {
  description = "Externally supplied KMS CMK ARN for encryption at rest."
  type        = string
  default     = null
}

variable "auth_token" {
  description = "Optional externally supplied AUTH token for Valkey (injected post-Step-96; never committed)."
  type        = string
  default     = null
  sensitive   = true
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
