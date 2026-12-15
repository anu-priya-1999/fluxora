provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = "fluxora"
      Environment = "staging"
      ManagedBy   = "terraform"
      Step        = "80"
      AutoCleanup = "true"
    }
  }
}
