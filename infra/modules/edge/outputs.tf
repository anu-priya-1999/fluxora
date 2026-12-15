output "alb_dns_name" {
  description = "DNS name of the Application Load Balancer."
  value       = aws_lb.this.dns_name
}

output "alb_arn" {
  description = "ARN of the Application Load Balancer."
  value       = aws_lb.this.arn
}

output "api_target_group_arn" {
  description = "ARN of the API target group."
  value       = aws_lb_target_group.api.arn
}

output "web_target_group_arn" {
  description = "ARN of the Web target group."
  value       = aws_lb_target_group.web.arn
}

output "waf_web_acl_arn" {
  description = "ARN of the Regional WAFv2 Web ACL."
  value       = aws_wafv2_web_acl.this.arn
}
