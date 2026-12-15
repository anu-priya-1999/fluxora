output "vpc_id" {
  value = module.network.vpc_id
}

output "security_group_ids" {
  value = module.network.security_group_ids
}

output "iam_roles" {
  value = {
    trusted_execution    = module.iam.trusted_execution_role_arn
    analysis_execution   = module.iam.analysis_execution_role_arn
    api_task             = module.iam.api_task_role_arn
    trusted_workers_task = module.iam.trusted_workers_task_role_arn
    broker_task          = module.iam.broker_task_role_arn
    analysis_task        = module.iam.analysis_task_role_arn
  }
}

output "ecr_repository_urls" {
  value = module.ecr.repository_urls
}

output "database_primary_endpoint" {
  value = module.database.primary_endpoint
}

output "database_read_replica_endpoint" {
  value = module.database.read_replica_endpoint
}

output "cache_primary_endpoint" {
  value = module.cache.primary_endpoint_address
}

output "alb_dns_name" {
  value = module.edge.alb_dns_name
}
