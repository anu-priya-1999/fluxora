resource "aws_elasticache_subnet_group" "this" {
  name        = "${var.name_prefix}-valkey-subnet-group"
  description = "Isolated private subnet group for Fluxora ElastiCache Valkey"
  subnet_ids  = var.db_subnet_ids

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-valkey-subnet-group"
  })
}

resource "aws_elasticache_parameter_group" "this" {
  name        = "${var.name_prefix}-valkey-params"
  family      = var.parameter_group_family
  description = "Fluxora ElastiCache Valkey parameter group"

  tags = var.tags
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id = "${var.name_prefix}-valkey"
  description          = "Fluxora ElastiCache Valkey replication group (TLS + encryption at rest)"

  engine                     = "valkey"
  engine_version             = var.engine_version
  node_type                  = var.node_type
  num_cache_clusters         = var.num_cache_clusters
  automatic_failover_enabled = var.automatic_failover_enabled
  multi_az_enabled           = var.multi_az_enabled
  port                       = 6379

  subnet_group_name    = aws_elasticache_subnet_group.this.name
  security_group_ids   = [var.cache_security_group_id]
  parameter_group_name = aws_elasticache_parameter_group.this.name

  at_rest_encryption_enabled = true
  kms_key_id                 = var.kms_key_arn
  transit_encryption_enabled = true
  transit_encryption_mode    = "required"
  auth_token                 = var.auth_token

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-valkey"
  })
}
