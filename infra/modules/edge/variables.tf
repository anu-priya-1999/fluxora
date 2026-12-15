variable "name_prefix" {
  description = "Resource naming prefix."
  type        = string
}

variable "vpc_id" {
  description = "VPC ID for ALB target groups."
  type        = string
}

variable "public_subnet_ids" {
  description = "Public subnet IDs for the internet-facing ALB."
  type        = list(string)
}

variable "alb_security_group_id" {
  description = "Security Group ID for the ALB."
  type        = string
}

variable "acm_certificate_arn" {
  description = "Externally supplied ACM certificate ARN for HTTPS listener TLS termination."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:acm:[a-z0-9-]+:[0-9]{12}:certificate/[a-zA-Z0-9-]+$", var.acm_certificate_arn))
    error_message = "acm_certificate_arn must be a valid ACM certificate ARN."
  }
}

variable "api_port" {
  description = "Port for the Fluxora API target group."
  type        = number
  default     = 3001
}

variable "web_port" {
  description = "Port for the Fluxora Web target group."
  type        = number
  default     = 3000
}

variable "enable_deletion_protection" {
  description = "Enable ALB deletion protection."
  type        = bool
  default     = true
}

variable "waf_rate_limit" {
  description = "Maximum requests per 5-minute window per IP before WAF blocks."
  type        = number
  default     = 2000
}

variable "kms_key_arn" {
  description = "Optional externally supplied KMS CMK ARN for WAF CloudWatch Log Group encryption (required in production)."
  type        = string
  default     = null
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
