resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-vpc"
  })
}

# Lock down the VPC default security group so no workload can inherit permissive rules.
resource "aws_default_security_group" "default" {
  vpc_id = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-default-sg-locked"
  })
}

# VPC Flow Logs for network auditability
resource "aws_cloudwatch_log_group" "flow_logs" {
  name              = "/vpc/${var.name_prefix}-flow-logs"
  retention_in_days = 365
  kms_key_id        = var.kms_key_arn

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-flow-logs"
  })
}

data "aws_iam_policy_document" "flow_logs_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.aws_account_id]
    }
  }
}

resource "aws_iam_role" "flow_logs" {
  name               = "${var.name_prefix}-vpc-flow-logs-role"
  assume_role_policy = data.aws_iam_policy_document.flow_logs_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "flow_logs_permissions" {
  statement {
    sid    = "AllowFlowLogsStreamWrite"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents"
    ]
    resources = ["${aws_cloudwatch_log_group.flow_logs.arn}:log-stream:*"]
  }

  # logs:DescribeLogStreams supports log-group resource-level authorization
  # per the AWS CloudWatch Logs Service Authorization Reference.
  statement {
    sid       = "AllowFlowLogsStreamDescribe"
    effect    = "Allow"
    actions   = ["logs:DescribeLogStreams"]
    resources = [aws_cloudwatch_log_group.flow_logs.arn]
  }

  # logs:DescribeLogGroups is required by AWS VPC Flow Logs delivery to verify
  # the target log group, and does not support resource-level authorization in
  # AWS IAM (AWS CloudWatch Logs Service Authorization Reference requires "*").
  statement {
    sid       = "AllowFlowLogsDescribeLogGroupsRequiredWildcard"
    effect    = "Allow"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "flow_logs" {
  name   = "${var.name_prefix}-vpc-flow-logs-policy"
  role   = aws_iam_role.flow_logs.id
  policy = data.aws_iam_policy_document.flow_logs_permissions.json
}

resource "aws_flow_log" "this" {
  iam_role_arn    = aws_iam_role.flow_logs.arn
  log_destination = aws_cloudwatch_log_group.flow_logs.arn
  traffic_type    = "ALL"
  vpc_id          = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-vpc-flow-log"
  })
}

# ---------------------------------------------------------------------------
# Subnets (isolated by purpose)
# ---------------------------------------------------------------------------

resource "aws_subnet" "public" {
  count                   = length(var.public_subnet_cidrs)
  vpc_id                  = aws_vpc.this.id
  cidr_block              = var.public_subnet_cidrs[count.index]
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-public-${var.availability_zones[count.index]}"
    Tier = "public-alb"
  })
}

resource "aws_subnet" "app" {
  count                   = length(var.app_subnet_cidrs)
  vpc_id                  = aws_vpc.this.id
  cidr_block              = var.app_subnet_cidrs[count.index]
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-app-${var.availability_zones[count.index]}"
    Tier = "private-app"
  })
}

resource "aws_subnet" "analysis" {
  count                   = length(var.analysis_subnet_cidrs)
  vpc_id                  = aws_vpc.this.id
  cidr_block              = var.analysis_subnet_cidrs[count.index]
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-analysis-${var.availability_zones[count.index]}"
    Tier = "private-analysis-isolated"
  })
}

resource "aws_subnet" "db" {
  count                   = length(var.db_subnet_cidrs)
  vpc_id                  = aws_vpc.this.id
  cidr_block              = var.db_subnet_cidrs[count.index]
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-db-${var.availability_zones[count.index]}"
    Tier = "private-data-isolated"
  })
}

# ---------------------------------------------------------------------------
# Internet Gateway & Optional NAT Gateway (public ALB + app subnets only)
# ---------------------------------------------------------------------------

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-igw"
  })
}

resource "aws_eip" "nat" {
  count  = var.enable_nat_gateway ? 1 : 0
  domain = "vpc"

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-nat-eip"
  })
}

resource "aws_nat_gateway" "this" {
  count         = var.enable_nat_gateway ? 1 : 0
  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.public[0].id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-nat-gw"
  })

  depends_on = [aws_internet_gateway.this]
}

# ---------------------------------------------------------------------------
# Route Tables (strictly isolated by tier)
# ---------------------------------------------------------------------------

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-public-rt"
  })
}

resource "aws_route" "public_igw" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.this.id
}

resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "app" {
  vpc_id = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-app-rt"
  })
}

resource "aws_route" "app_nat" {
  count                  = var.enable_nat_gateway ? 1 : 0
  route_table_id         = aws_route_table.app.id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.this[0].id
}

resource "aws_route_table_association" "app" {
  count          = length(aws_subnet.app)
  subnet_id      = aws_subnet.app[count.index].id
  route_table_id = aws_route_table.app.id
}

# Analysis route table: NO NAT route, NO IGW route. Only local VPC + S3 Gateway Endpoint.
resource "aws_route_table" "analysis" {
  vpc_id = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-analysis-isolated-rt"
  })
}

resource "aws_route_table_association" "analysis" {
  count          = length(aws_subnet.analysis)
  subnet_id      = aws_subnet.analysis[count.index].id
  route_table_id = aws_route_table.analysis.id
}

# Database route table: NO NAT route, NO IGW route. Strictly local VPC.
resource "aws_route_table" "db" {
  vpc_id = aws_vpc.this.id

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-db-isolated-rt"
  })
}

resource "aws_route_table_association" "db" {
  count          = length(aws_subnet.db)
  subnet_id      = aws_subnet.db[count.index].id
  route_table_id = aws_route_table.db.id
}

# ---------------------------------------------------------------------------
# VPC Endpoints (S3 Gateway + ecr.api / ecr.dkr / logs Interface Endpoints)
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "s3_gateway_endpoint" {
  # Allow ECR image layer pulls from the regional Starport bucket for this account.
  statement {
    sid    = "AllowRegionalEcrStarportLayerPulls"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::prod-${var.aws_region}-starport-layer-bucket/*"]
    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalAccount"
      values   = [var.aws_account_id]
    }
  }

  # Allow Fluxora account principals (trusted app/worker task roles) to access Fluxora buckets only.
  # Analysis tasks omit taskRoleArn and have zero IAM credentials to invoke S3 APIs.
  statement {
    sid    = "AllowFluxoraBucketsWithinAccount"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
      "s3:GetBucketLocation"
    ]
    resources = [
      "arn:aws:s3:::${var.snapshots_bucket_name}",
      "arn:aws:s3:::${var.snapshots_bucket_name}/*",
      "arn:aws:s3:::${var.dr_backups_bucket_name}",
      "arn:aws:s3:::${var.dr_backups_bucket_name}/*"
    ]
    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalAccount"
      values   = [var.aws_account_id]
    }
  }
}

# S3 Gateway Endpoint has no Security Group; controlled via route tables and endpoint policy.
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.this.id
  service_name      = "com.amazonaws.${var.aws_region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.app.id, aws_route_table.analysis.id]
  policy            = data.aws_iam_policy_document.s3_gateway_endpoint.json

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-s3-gateway-vpce"
  })
}

data "aws_iam_policy_document" "ecr_endpoint" {
  statement {
    sid    = "AllowEcrTokenWithinAccount"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalAccount"
      values   = [var.aws_account_id]
    }
  }

  statement {
    sid    = "AllowFluxoraEcrImagePullWithinAccount"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage"
    ]
    resources = ["arn:aws:ecr:${var.aws_region}:${var.aws_account_id}:repository/${var.name_prefix}-*"]
    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalAccount"
      values   = [var.aws_account_id]
    }
  }
}

data "aws_iam_policy_document" "logs_endpoint" {
  statement {
    sid    = "AllowFluxoraCloudWatchLogsWithinAccount"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents"
    ]
    resources = [
      "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-api:log-stream:*",
      "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-web:log-stream:*",
      "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-workers:log-stream:*",
      "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-broker:log-stream:*",
      "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-analysis:log-stream:*"
    ]
    condition {
      test     = "StringEquals"
      variable = "aws:PrincipalAccount"
      values   = [var.aws_account_id]
    }
  }
}

resource "aws_vpc_endpoint" "ecr_api" {
  count               = var.enable_interface_endpoints ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${var.aws_region}.ecr.api"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = aws_subnet.app[*].id
  security_group_ids  = [aws_security_group.interface_endpoints.id]
  private_dns_enabled = true
  policy              = data.aws_iam_policy_document.ecr_endpoint.json

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-ecr-api-vpce"
  })
}

resource "aws_vpc_endpoint" "ecr_dkr" {
  count               = var.enable_interface_endpoints ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${var.aws_region}.ecr.dkr"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = aws_subnet.app[*].id
  security_group_ids  = [aws_security_group.interface_endpoints.id]
  private_dns_enabled = true
  policy              = data.aws_iam_policy_document.ecr_endpoint.json

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-ecr-dkr-vpce"
  })
}

resource "aws_vpc_endpoint" "logs" {
  count               = var.enable_interface_endpoints ? 1 : 0
  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${var.aws_region}.logs"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = aws_subnet.app[*].id
  security_group_ids  = [aws_security_group.interface_endpoints.id]
  private_dns_enabled = true
  policy              = data.aws_iam_policy_document.logs_endpoint.json

  tags = merge(var.tags, {
    Name = "${var.name_prefix}-logs-vpce"
  })
}

# ---------------------------------------------------------------------------
# Route 53 Resolver DNS Firewall (filters AmazonProvidedDNS queries only;
# direct-IP and DoH egress are constrained by SG allowlisting + no-NAT routing)
# ---------------------------------------------------------------------------

resource "aws_route53_resolver_firewall_config" "this" {
  resource_id        = aws_vpc.this.id
  firewall_fail_open = "DISABLED"
}

resource "aws_route53_resolver_firewall_domain_list" "allowed" {
  name = "${var.name_prefix}-allowed-domains"
  domains = distinct(concat([
    "*.dkr.ecr.${var.aws_region}.amazonaws.com.",
    "api.ecr.${var.aws_region}.amazonaws.com.",
    "logs.${var.aws_region}.amazonaws.com.",
    "s3.${var.aws_region}.amazonaws.com.",
    "broker.fluxora.internal."
  ], var.additional_allowed_domains))

  tags = var.tags
}

resource "aws_route53_resolver_firewall_domain_list" "block_all" {
  name    = "${var.name_prefix}-block-all-domains"
  domains = ["*."]

  tags = var.tags
}

resource "aws_route53_resolver_firewall_rule_group" "this" {
  name = "${var.name_prefix}-dns-firewall-rg"

  tags = var.tags
}

resource "aws_route53_resolver_firewall_rule" "allow_approved" {
  name                    = "allow-approved-private-and-service-domains"
  action                  = "ALLOW"
  firewall_domain_list_id = aws_route53_resolver_firewall_domain_list.allowed.id
  firewall_rule_group_id  = aws_route53_resolver_firewall_rule_group.this.id
  priority                = 100
}

resource "aws_route53_resolver_firewall_rule" "block_default" {
  name                    = "block-all-other-domains"
  action                  = "BLOCK"
  block_response          = "NXDOMAIN"
  firewall_domain_list_id = aws_route53_resolver_firewall_domain_list.block_all.id
  firewall_rule_group_id  = aws_route53_resolver_firewall_rule_group.this.id
  priority                = 999
}

resource "aws_route53_resolver_firewall_rule_group_association" "this" {
  name                   = "${var.name_prefix}-dns-firewall-assoc"
  firewall_rule_group_id = aws_route53_resolver_firewall_rule_group.this.id
  vpc_id                 = aws_vpc.this.id
  priority               = 101
  mutation_protection    = var.dns_firewall_mutation_protection

  tags = var.tags
}
