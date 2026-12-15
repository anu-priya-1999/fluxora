variable "name_prefix" {
  description = "Resource naming prefix (e.g., fluxora-staging or fluxora-prod)."
  type        = string

  validation {
    condition     = can(regex("^fluxora-(staging|prod|production)$", var.name_prefix))
    error_message = "name_prefix must start with fluxora-staging, fluxora-prod, or fluxora-production."
  }
}

variable "aws_region" {
  description = "Target AWS region."
  type        = string
}

variable "aws_account_id" {
  description = "Explicit 12-digit AWS account ID used for VPC endpoint policies (no live STS data lookup)."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit numeric AWS account ID."
  }
}

variable "vpc_cidr" {
  description = "IPv4 CIDR block for the VPC."
  type        = string

  validation {
    condition     = can(cidrhost(var.vpc_cidr, 0))
    error_message = "vpc_cidr must be a valid IPv4 CIDR block."
  }
}

variable "availability_zones" {
  description = "List of availability zones for multi-subnet placement."
  type        = list(string)

  validation {
    condition     = length(var.availability_zones) >= 2
    error_message = "At least two availability zones are required."
  }
}

variable "public_subnet_cidrs" {
  description = "Public subnet CIDRs for internet-facing ALB only."
  type        = list(string)
}

variable "app_subnet_cidrs" {
  description = "Private subnet CIDRs for API, Web, trusted workers, and Broker."
  type        = list(string)
}

variable "analysis_subnet_cidrs" {
  description = "Isolated private subnet CIDRs for untrusted analysis Fargate tasks (no NAT, no IGW)."
  type        = list(string)
}

variable "db_subnet_cidrs" {
  description = "Isolated private subnet CIDRs for RDS PostgreSQL and ElastiCache Valkey."
  type        = list(string)
}

variable "enable_nat_gateway" {
  description = "Whether to provision a NAT Gateway for private app subnets only (false in staging to stay within credit budget; never attached to analysis or db subnets)."
  type        = bool
  default     = false
}

variable "enable_interface_endpoints" {
  description = "Whether to provision PrivateLink interface endpoints for ecr.api, ecr.dkr, and logs."
  type        = bool
  default     = true
}

variable "s3_prefix_list_id" {
  description = "Explicit AWS-managed S3 prefix list ID for the target region (e.g., pl-63a5400a for us-east-1)."
  type        = string

  validation {
    condition     = can(regex("^pl-[a-z0-9]+$", var.s3_prefix_list_id))
    error_message = "s3_prefix_list_id must be a valid AWS prefix list ID (e.g., pl-63a5400a)."
  }
}

variable "snapshots_bucket_name" {
  description = "Name of the snapshots S3 bucket for S3 Gateway Endpoint policy scoping."
  type        = string
}

variable "dr_backups_bucket_name" {
  description = "Name of the DR backups S3 bucket for S3 Gateway Endpoint policy scoping."
  type        = string
}

variable "alb_ingress_cidrs" {
  description = "Allowed IPv4 CIDRs for ALB HTTPS/HTTP ingress."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "api_port" {
  description = "Container port for the Fluxora API service."
  type        = number
  default     = 3001
}

variable "web_port" {
  description = "Container port for the Fluxora Web service."
  type        = number
  default     = 3000
}

variable "broker_port" {
  description = "TLS port for the Trusted Broker endpoint."
  type        = number
  default     = 8443
}

variable "kms_key_arn" {
  description = "Optional externally supplied KMS key ARN for VPC Flow Logs CloudWatch Log Group encryption."
  type        = string
  default     = null
}

variable "dns_firewall_mutation_protection" {
  description = "Mutation protection mode for Route 53 Resolver DNS Firewall VPC association (ENABLED in prod, DISABLED in staging)."
  type        = string
  default     = "DISABLED"

  validation {
    condition     = contains(["ENABLED", "DISABLED"], var.dns_firewall_mutation_protection)
    error_message = "dns_firewall_mutation_protection must be ENABLED or DISABLED."
  }
}

variable "additional_allowed_domains" {
  description = "Additional domains explicitly allowed by the VPC Route 53 Resolver DNS Firewall rule group (e.g., GitHub/Anthropic/Clerk for trusted app workloads)."
  type        = list(string)
  default     = []
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
