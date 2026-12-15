variable "environment" {
  description = "Environment identifier (must be staging)."
  type        = string
  default     = "staging"

  validation {
    condition     = var.environment == "staging"
    error_message = "Staging root only permits environment = \"staging\"."
  }
}

variable "aws_region" {
  description = "Target AWS region."
  type        = string
  default     = "us-east-1"
}

variable "aws_account_id" {
  description = "Explicit 12-digit AWS account ID (placeholder in example tfvars)."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit numeric AWS account ID."
  }
}

variable "vpc_cidr" {
  description = "Staging VPC CIDR."
  type        = string
  default     = "10.10.0.0/16"
}

variable "availability_zones" {
  description = "Explicit availability zones for staging."
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]
}

variable "public_subnet_cidrs" {
  description = "Public ALB subnet CIDRs."
  type        = list(string)
  default     = ["10.10.1.0/24", "10.10.2.0/24"]
}

variable "app_subnet_cidrs" {
  description = "Private app/worker/broker subnet CIDRs."
  type        = list(string)
  default     = ["10.10.11.0/24", "10.10.12.0/24"]
}

variable "analysis_subnet_cidrs" {
  description = "Isolated private analysis subnet CIDRs (no NAT, no IGW)."
  type        = list(string)
  default     = ["10.10.21.0/24", "10.10.22.0/24"]
}

variable "db_subnet_cidrs" {
  description = "Isolated private database/cache subnet CIDRs."
  type        = list(string)
  default     = ["10.10.31.0/24", "10.10.32.0/24"]
}

variable "s3_prefix_list_id" {
  description = "Explicit AWS-managed S3 prefix list ID for the target region."
  type        = string
}

variable "acm_certificate_arn" {
  description = "Externally supplied ACM certificate ARN for ALB HTTPS."
  type        = string
}

variable "kms_key_arn" {
  description = "Optional externally supplied KMS CMK ARN (never created before Step 96)."
  type        = string
  default     = null
}

variable "enable_nat_gateway" {
  description = "Disabled by default in staging per ADR-027 §6.3 credit guardrails."
  type        = bool
  default     = false
}

variable "enable_interface_endpoints" {
  description = "Enable PrivateLink interface endpoints for Fargate zero-NAT pulls and logs."
  type        = bool
  default     = true
}

variable "db_engine_version" {
  description = "RDS PostgreSQL 18 version (reverify supported minor versions in target region post-Step-96 before provisioning)."
  type        = string
  default     = "18.7"
}

variable "db_instance_class" {
  description = "Staging RDS instance class (Single-AZ db.t4g.micro)."
  type        = string
  default     = "db.t4g.micro"
}

variable "cache_engine_version" {
  description = "ElastiCache Valkey engine version (reverify supported versions in target region post-Step-96 before provisioning)."
  type        = string
  default     = "8.1"
}

variable "cache_parameter_group_family" {
  description = "ElastiCache Valkey parameter group family matching cache_engine_version."
  type        = string
  default     = "valkey8"
}

variable "cache_node_type" {
  description = "Staging ElastiCache Valkey node type."
  type        = string
  default     = "cache.t4g.micro"
}

variable "valkey_auth_token" {
  description = "Optional externally supplied Valkey AUTH token (injected post-Step-96)."
  type        = string
  default     = null
  sensitive   = true
}
