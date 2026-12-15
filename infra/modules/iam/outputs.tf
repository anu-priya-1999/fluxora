output "trusted_execution_role_arn" {
  description = "ECS task execution role ARN for trusted services (API, Web, Workers, Broker)."
  value       = aws_iam_role.trusted_execution.arn
}

output "analysis_execution_role_arn" {
  description = "ECS task execution role ARN for untrusted analysis tasks (ECR pull + logs only)."
  value       = aws_iam_role.analysis_execution.arn
}

output "api_task_role_arn" {
  description = "Least-privilege IAM task role ARN for the API service."
  value       = aws_iam_role.api_task.arn
}

output "trusted_workers_task_role_arn" {
  description = "Least-privilege IAM task role ARN for trusted worker pools."
  value       = aws_iam_role.trusted_workers_task.arn
}

output "broker_task_role_arn" {
  description = "Least-privilege IAM task role ARN for the Trusted Broker."
  value       = aws_iam_role.broker_task.arn
}

output "analysis_task_role_arn" {
  description = "Always null: untrusted analysis tasks must have NO taskRoleArn."
  value       = null
}
