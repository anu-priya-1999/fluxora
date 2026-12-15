output "repository_arns" {
  description = "List of all ECR repository ARNs."
  value       = [for r in aws_ecr_repository.this : r.arn]
}

output "repository_urls" {
  description = "Map of service name to ECR repository URL."
  value       = { for k, r in aws_ecr_repository.this : k => r.repository_url }
}
