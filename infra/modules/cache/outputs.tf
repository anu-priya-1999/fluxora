output "primary_endpoint_address" {
  description = "Primary ElastiCache Valkey endpoint address."
  value       = aws_elasticache_replication_group.this.primary_endpoint_address
}

output "reader_endpoint_address" {
  description = "Reader ElastiCache Valkey endpoint address."
  value       = aws_elasticache_replication_group.this.reader_endpoint_address
}
