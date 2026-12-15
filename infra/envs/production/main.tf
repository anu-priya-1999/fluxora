locals {
  name_prefix = "fluxora-${var.environment}"
  tags = {
    Environment = var.environment
  }
}

module "storage" {
  source = "../../modules/storage"

  name_prefix    = local.name_prefix
  aws_account_id = var.aws_account_id
  kms_key_arn    = var.kms_key_arn
  force_destroy  = false
  tags           = local.tags
}

module "ecr" {
  source = "../../modules/ecr"

  name_prefix    = local.name_prefix
  aws_account_id = var.aws_account_id
  kms_key_arn    = var.kms_key_arn
  tags           = local.tags
}

module "network" {
  source = "../../modules/network"

  name_prefix                      = local.name_prefix
  aws_region                       = var.aws_region
  aws_account_id                   = var.aws_account_id
  vpc_cidr                         = var.vpc_cidr
  availability_zones               = var.availability_zones
  public_subnet_cidrs              = var.public_subnet_cidrs
  app_subnet_cidrs                 = var.app_subnet_cidrs
  analysis_subnet_cidrs            = var.analysis_subnet_cidrs
  db_subnet_cidrs                  = var.db_subnet_cidrs
  enable_nat_gateway               = var.enable_nat_gateway
  enable_interface_endpoints       = var.enable_interface_endpoints
  s3_prefix_list_id                = var.s3_prefix_list_id
  snapshots_bucket_name            = module.storage.snapshots_bucket_name
  dr_backups_bucket_name           = module.storage.dr_backups_bucket_name
  kms_key_arn                      = var.kms_key_arn
  dns_firewall_mutation_protection = "ENABLED"
  additional_allowed_domains = [
    "api.github.com.",
    "github.com.",
    "api.anthropic.com.",
    "*.clerk.accounts.dev."
  ]
  tags = local.tags
}

module "iam" {
  source = "../../modules/iam"

  name_prefix           = local.name_prefix
  aws_region            = var.aws_region
  aws_account_id        = var.aws_account_id
  ecs_cluster_name      = "${local.name_prefix}-cluster"
  analysis_task_family  = "${local.name_prefix}-analysis"
  ecr_repository_arns   = module.ecr.repository_arns
  snapshots_bucket_arn  = module.storage.snapshots_bucket_arn
  dr_backups_bucket_arn = module.storage.dr_backups_bucket_arn
  kms_key_arn           = var.kms_key_arn
  tags                  = local.tags
}

module "database" {
  source = "../../modules/database"

  name_prefix                 = local.name_prefix
  db_subnet_ids               = module.network.db_subnet_ids
  database_security_group_id  = module.network.security_group_ids.database
  engine_version              = var.db_engine_version
  instance_class              = var.db_instance_class
  replica_instance_class      = var.db_replica_instance_class
  multi_az                    = true
  create_read_replica         = true
  backup_retention_period     = 30
  kms_key_arn                 = var.kms_key_arn
  deletion_protection         = true
  skip_final_snapshot         = false
  enable_performance_insights = true
  tags                        = local.tags
}

module "cache" {
  source = "../../modules/cache"

  name_prefix                = local.name_prefix
  db_subnet_ids              = module.network.db_subnet_ids
  cache_security_group_id    = module.network.security_group_ids.cache
  engine_version             = var.cache_engine_version
  parameter_group_family     = var.cache_parameter_group_family
  node_type                  = var.cache_node_type
  num_cache_clusters         = 2
  automatic_failover_enabled = true
  multi_az_enabled           = true
  kms_key_arn                = var.kms_key_arn
  auth_token                 = var.valkey_auth_token
  tags                       = local.tags
}

module "edge" {
  source = "../../modules/edge"

  name_prefix                = local.name_prefix
  vpc_id                     = module.network.vpc_id
  public_subnet_ids          = module.network.public_subnet_ids
  alb_security_group_id      = module.network.security_group_ids.alb
  acm_certificate_arn        = var.acm_certificate_arn
  kms_key_arn                = var.kms_key_arn
  enable_deletion_protection = true
  tags                       = local.tags
}
