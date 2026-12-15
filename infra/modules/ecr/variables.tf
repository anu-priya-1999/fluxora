variable "name_prefix" {
  description = "Resource naming prefix."
  type        = string
}

variable "aws_account_id" {
  description = "Explicit 12-digit AWS account ID for ECR repository policy."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit numeric AWS account ID."
  }
}

variable "repository_names" {
  description = "Logical Fluxora service names for private ECR repositories."
  type        = list(string)
  default     = ["api", "web", "workers", "analysis", "broker"]
}

variable "kms_key_arn" {
  description = "Optional externally supplied KMS key ARN for ECR encryption."
  type        = string
  default     = null
}

variable "max_image_count" {
  description = "Maximum number of tagged images to retain per repository."
  type        = number
  default     = 20
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
