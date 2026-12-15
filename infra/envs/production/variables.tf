variable "environment" {
  description = "Environment identifier (must be prod)."
  type        = string
  default     = "prod"

  validation {
    condition     = var.environment == "prod"
    error_message = "Production root only permits environment = \"prod\" (never staging)."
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
  description = "Production VPC CIDR."
  type        = string
  default     = "10.20.0.0/16"
}

variable "availability_zones" {
  description = "Explicit availability zones for production Multi-AZ."
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]
}

variable "public_subnet_cidrs" {
  description = "Public ALB subnet CIDRs."
  type        = list(string)
  default     = ["10.20.1.0/24", "10.20.2.0/24"]
}

variable "app_subnet_cidrs" {
  description = "Private app/worker/broker subnet CIDRs."
  type        = list(string)
  default     = ["10.20.11.0/24", "10.20.12.0/24"]
}

variable "analysis_subnet_cidrs" {
  description = "Isolated private analysis subnet CIDRs (no NAT, no IGW)."
  type        = list(string)
  default     = ["10.20.21.0/24", "10.20.22.0/24"]
}

variable "db_subnet_cidrs" {
  description = "Isolated private database/cache subnet CIDRs."
  type        = list(string)
  default     = ["10.20.31.0/24", "10.20.32.0/24"]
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
  description = "Required externally supplied KMS CMK ARN for production encryption at rest (never created before Step 96)."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:kms:[a-z0-9-]+:[0-9]{12}:key/[a-zA-Z0-9-]+$", var.kms_key_arn))
    error_message = "Production requires a valid externally supplied KMS CMK ARN."
  }
}

variable "enable_nat_gateway" {
  description = "Enabled in production for private app/worker subnets only (never attached to analysis or db subnets)."
  type        = bool
  default     = true
}

variable "enable_interface_endpoints" {
  description = "Enable PrivateLink interface endpoints for ecr.api, ecr.dkr, and logs."
  type        = bool
  default     = true
}

variable "db_engine_version" {
  description = "RDS PostgreSQL 18 version (reverify supported minor versions in target region post-Step-96 before provisioning)."
  type        = string
  default     = "18.7"
}

variable "db_instance_class" {
  description = "Production RDS primary instance class (Multi-AZ db.t4g.small)."
  type        = string
  default     = "db.t4g.small"
}

variable "db_replica_instance_class" {
  description = "Production RDS read replica instance class."
  type        = string
  default     = "db.t4g.small"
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
  description = "Production ElastiCache Valkey node type."
  type        = string
  default     = "cache.t4g.micro"
}

variable "valkey_auth_token" {
  description = "Optional externally supplied Valkey AUTH token (injected post-Step-96)."
  type        = string
  default     = null
  sensitive   = true
}
