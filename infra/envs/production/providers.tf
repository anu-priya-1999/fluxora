provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = "fluxora"
      Environment = "prod"
      ManagedBy   = "terraform"
      Step        = "80"
    }
  }
}
