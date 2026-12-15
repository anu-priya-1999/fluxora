output "vpc_id" {
  description = "ID of the Fluxora VPC."
  value       = aws_vpc.this.id
}

output "public_subnet_ids" {
  description = "Public subnet IDs (ALB only)."
  value       = aws_subnet.public[*].id
}

output "app_subnet_ids" {
  description = "Private application/worker subnet IDs."
  value       = aws_subnet.app[*].id
}

output "analysis_subnet_ids" {
  description = "Isolated private analysis subnet IDs (no NAT, no IGW)."
  value       = aws_subnet.analysis[*].id
}

output "db_subnet_ids" {
  description = "Isolated private database/cache subnet IDs."
  value       = aws_subnet.db[*].id
}

output "security_group_ids" {
  description = "Map of Security Group IDs by workload tier."
  value = {
    alb                 = aws_security_group.alb.id
    api                 = aws_security_group.api.id
    web                 = aws_security_group.web.id
    trusted_workers     = aws_security_group.trusted_workers.id
    broker              = aws_security_group.broker.id
    analysis            = aws_security_group.analysis.id
    database            = aws_security_group.database.id
    cache               = aws_security_group.cache.id
    interface_endpoints = aws_security_group.interface_endpoints.id
  }
}

output "s3_gateway_endpoint_id" {
  description = "ID of the S3 Gateway VPC Endpoint."
  value       = aws_vpc_endpoint.s3.id
}

output "dns_firewall_rule_group_id" {
  description = "ID of the Route 53 Resolver DNS Firewall rule group."
  value       = aws_route53_resolver_firewall_rule_group.this.id
}
