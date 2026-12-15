variable "name_prefix" {
  description = "Resource naming prefix."
  type        = string
}

variable "aws_account_id" {
  description = "Explicit 12-digit AWS account ID for restrictive bucket policies."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit numeric AWS account ID."
  }
}

variable "kms_key_arn" {
  description = "Optional externally supplied KMS CMK ARN for SSE-KMS (never created before Step 96)."
  type        = string
  default     = null
}

variable "force_destroy" {
  description = "Allow bucket destruction when non-empty (true only for ephemeral staging)."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Common resource tags."
  type        = map(string)
  default     = {}
}
