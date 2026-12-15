# ---------------------------------------------------------------------------
# Security Groups (AWS SGs support allow rules only; no default allow-all egress)
# ---------------------------------------------------------------------------

resource "aws_security_group" "alb" {
  name        = "${var.name_prefix}-alb-sg"
  description = "Internet-facing ALB security group"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-alb-sg" })
}

resource "aws_security_group" "api" {
  name        = "${var.name_prefix}-api-sg"
  description = "Fluxora API Fargate tasks"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-api-sg" })
}

resource "aws_security_group" "web" {
  name        = "${var.name_prefix}-web-sg"
  description = "Fluxora Web Fargate tasks"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-web-sg" })
}

resource "aws_security_group" "trusted_workers" {
  name        = "${var.name_prefix}-trusted-workers-sg"
  description = "Trusted worker pools (ingest, impact, simulation, ai)"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-trusted-workers-sg" })
}

resource "aws_security_group" "broker" {
  name        = "${var.name_prefix}-broker-sg"
  description = "Trusted Broker for zero-credential analysis tasks"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-broker-sg" })
}

resource "aws_security_group" "analysis" {
  name        = "${var.name_prefix}-analysis-sg"
  description = "Isolated untrusted analysis tasks (restrictive allowlisted egress only)"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-analysis-sg" })
}

resource "aws_security_group" "database" {
  name        = "${var.name_prefix}-database-sg"
  description = "RDS PostgreSQL 18 security group"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-database-sg" })
}

resource "aws_security_group" "cache" {
  name        = "${var.name_prefix}-cache-sg"
  description = "ElastiCache Valkey security group"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-cache-sg" })
}

resource "aws_security_group" "interface_endpoints" {
  name        = "${var.name_prefix}-interface-endpoints-sg"
  description = "VPC Interface Endpoints (ecr.api, ecr.dkr, logs)"
  vpc_id      = aws_vpc.this.id
  tags        = merge(var.tags, { Name = "${var.name_prefix}-interface-endpoints-sg" })
}

# --- ALB Rules ---
resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  for_each          = toset(var.alb_ingress_cidrs)
  security_group_id = aws_security_group.alb.id
  description       = "Allow HTTPS ingress to ALB"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_ingress_rule" "alb_http_redirect" {
  for_each          = toset(var.alb_ingress_cidrs)
  security_group_id = aws_security_group.alb.id
  description       = "Allow HTTP ingress for 301 redirect to HTTPS"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "alb_to_api" {
  security_group_id            = aws_security_group.alb.id
  description                  = "Forward API requests to API SG"
  ip_protocol                  = "tcp"
  from_port                    = var.api_port
  to_port                      = var.api_port
  referenced_security_group_id = aws_security_group.api.id
}

resource "aws_vpc_security_group_egress_rule" "alb_to_web" {
  security_group_id            = aws_security_group.alb.id
  description                  = "Forward Web requests to Web SG"
  ip_protocol                  = "tcp"
  from_port                    = var.web_port
  to_port                      = var.web_port
  referenced_security_group_id = aws_security_group.web.id
}

# --- API Rules ---
resource "aws_vpc_security_group_ingress_rule" "api_from_alb" {
  security_group_id            = aws_security_group.api.id
  description                  = "Allow API traffic from ALB"
  ip_protocol                  = "tcp"
  from_port                    = var.api_port
  to_port                      = var.api_port
  referenced_security_group_id = aws_security_group.alb.id
}

resource "aws_vpc_security_group_egress_rule" "api_to_db" {
  security_group_id            = aws_security_group.api.id
  description                  = "API to PostgreSQL 5432"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.database.id
}

resource "aws_vpc_security_group_egress_rule" "api_to_cache" {
  security_group_id            = aws_security_group.api.id
  description                  = "API to Valkey 6379"
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.cache.id
}

resource "aws_vpc_security_group_egress_rule" "api_to_endpoints" {
  security_group_id            = aws_security_group.api.id
  description                  = "API to PrivateLink interface endpoints (443)"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.interface_endpoints.id
}

resource "aws_vpc_security_group_egress_rule" "api_to_s3" {
  security_group_id = aws_security_group.api.id
  description       = "API to S3 Gateway Endpoint prefix list (443)"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = var.s3_prefix_list_id
}

resource "aws_vpc_security_group_egress_rule" "api_https_external" {
  security_group_id = aws_security_group.api.id
  description       = "API outbound HTTPS for Clerk/GitHub OAuth"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

# --- Web Rules ---
resource "aws_vpc_security_group_ingress_rule" "web_from_alb" {
  security_group_id            = aws_security_group.web.id
  description                  = "Allow Web traffic from ALB"
  ip_protocol                  = "tcp"
  from_port                    = var.web_port
  to_port                      = var.web_port
  referenced_security_group_id = aws_security_group.alb.id
}

resource "aws_vpc_security_group_egress_rule" "web_to_endpoints" {
  security_group_id            = aws_security_group.web.id
  description                  = "Web to PrivateLink interface endpoints (443)"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.interface_endpoints.id
}

resource "aws_vpc_security_group_egress_rule" "web_to_s3" {
  security_group_id = aws_security_group.web.id
  description       = "Web to S3 Gateway Endpoint prefix list (443)"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = var.s3_prefix_list_id
}

resource "aws_vpc_security_group_egress_rule" "web_https_external" {
  security_group_id = aws_security_group.web.id
  description       = "Web SSR outbound HTTPS for Clerk"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

# --- Trusted Workers Rules ---
resource "aws_vpc_security_group_egress_rule" "workers_to_db" {
  security_group_id            = aws_security_group.trusted_workers.id
  description                  = "Trusted workers to PostgreSQL 5432"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.database.id
}

resource "aws_vpc_security_group_egress_rule" "workers_to_cache" {
  security_group_id            = aws_security_group.trusted_workers.id
  description                  = "Trusted workers to Valkey 6379"
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.cache.id
}

resource "aws_vpc_security_group_egress_rule" "workers_to_endpoints" {
  security_group_id            = aws_security_group.trusted_workers.id
  description                  = "Trusted workers to PrivateLink interface endpoints (443)"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.interface_endpoints.id
}

resource "aws_vpc_security_group_egress_rule" "workers_to_s3" {
  security_group_id = aws_security_group.trusted_workers.id
  description       = "Trusted workers to S3 Gateway Endpoint prefix list (443)"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = var.s3_prefix_list_id
}

resource "aws_vpc_security_group_egress_rule" "workers_https_external" {
  security_group_id = aws_security_group.trusted_workers.id
  description       = "Trusted workers outbound HTTPS for GitHub App and LLM APIs"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

# --- Broker Rules ---
resource "aws_vpc_security_group_ingress_rule" "broker_from_analysis" {
  security_group_id            = aws_security_group.broker.id
  description                  = "Allow analysis tasks to reach Trusted Broker TLS port"
  ip_protocol                  = "tcp"
  from_port                    = var.broker_port
  to_port                      = var.broker_port
  referenced_security_group_id = aws_security_group.analysis.id
}

resource "aws_vpc_security_group_egress_rule" "broker_to_db" {
  security_group_id            = aws_security_group.broker.id
  description                  = "Broker to PostgreSQL 5432"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.database.id
}

resource "aws_vpc_security_group_egress_rule" "broker_to_cache" {
  security_group_id            = aws_security_group.broker.id
  description                  = "Broker to Valkey 6379"
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.cache.id
}

resource "aws_vpc_security_group_egress_rule" "broker_to_endpoints" {
  security_group_id            = aws_security_group.broker.id
  description                  = "Broker to PrivateLink interface endpoints (443)"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.interface_endpoints.id
}

resource "aws_vpc_security_group_egress_rule" "broker_to_s3" {
  security_group_id = aws_security_group.broker.id
  description       = "Broker to S3 Gateway Endpoint prefix list (443)"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = var.s3_prefix_list_id
}

# --- Analysis Task Rules (Strict allowlist only; NO 0.0.0.0/0, NO DB, NO Cache) ---
resource "aws_vpc_security_group_egress_rule" "analysis_to_broker" {
  security_group_id            = aws_security_group.analysis.id
  description                  = "Allow analysis task egress ONLY to Trusted Broker TLS port"
  ip_protocol                  = "tcp"
  from_port                    = var.broker_port
  to_port                      = var.broker_port
  referenced_security_group_id = aws_security_group.broker.id
}

resource "aws_vpc_security_group_egress_rule" "analysis_to_interface_endpoints" {
  security_group_id            = aws_security_group.analysis.id
  description                  = "Allow Fargate agent egress to ecr.api/ecr.dkr/logs interface endpoints"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.interface_endpoints.id
}

resource "aws_vpc_security_group_egress_rule" "analysis_to_s3_prefix_list" {
  security_group_id = aws_security_group.analysis.id
  description       = "Allow Fargate agent egress to S3 Gateway Endpoint prefix list for ECR Starport layers"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = var.s3_prefix_list_id
}

# --- Database Rules ---
resource "aws_vpc_security_group_ingress_rule" "db_from_api" {
  security_group_id            = aws_security_group.database.id
  description                  = "PostgreSQL ingress from API SG"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.api.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_workers" {
  security_group_id            = aws_security_group.database.id
  description                  = "PostgreSQL ingress from Trusted Workers SG"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.trusted_workers.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_broker" {
  security_group_id            = aws_security_group.database.id
  description                  = "PostgreSQL ingress from Broker SG"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.broker.id
}

# --- Cache Rules ---
resource "aws_vpc_security_group_ingress_rule" "cache_from_api" {
  security_group_id            = aws_security_group.cache.id
  description                  = "Valkey ingress from API SG"
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.api.id
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_workers" {
  security_group_id            = aws_security_group.cache.id
  description                  = "Valkey ingress from Trusted Workers SG"
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.trusted_workers.id
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_broker" {
  security_group_id            = aws_security_group.cache.id
  description                  = "Valkey ingress from Broker SG"
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = aws_security_group.broker.id
}

# --- Interface Endpoint Rules ---
resource "aws_vpc_security_group_ingress_rule" "endpoints_from_api" {
  security_group_id            = aws_security_group.interface_endpoints.id
  description                  = "Interface endpoints HTTPS from API SG"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.api.id
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_from_web" {
  security_group_id            = aws_security_group.interface_endpoints.id
  description                  = "Interface endpoints HTTPS from Web SG"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.web.id
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_from_workers" {
  security_group_id            = aws_security_group.interface_endpoints.id
  description                  = "Interface endpoints HTTPS from Trusted Workers SG"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.trusted_workers.id
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_from_broker" {
  security_group_id            = aws_security_group.interface_endpoints.id
  description                  = "Interface endpoints HTTPS from Broker SG"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.broker.id
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_from_analysis" {
  security_group_id            = aws_security_group.interface_endpoints.id
  description                  = "Interface endpoints HTTPS from Analysis SG (Fargate agent only)"
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = aws_security_group.analysis.id
}
