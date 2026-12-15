output "primary_endpoint" {
  description = "Primary RDS PostgreSQL endpoint."
  value       = aws_db_instance.primary.endpoint
}

output "read_replica_endpoint" {
  description = "Read replica RDS PostgreSQL endpoint (null if not provisioned)."
  value       = var.create_read_replica ? aws_db_instance.read_replica[0].endpoint : null
}

output "db_subnet_group_name" {
  description = "Name of the RDS DB subnet group."
  value       = aws_db_subnet_group.this.name
}
