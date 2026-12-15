output "snapshots_bucket_name" {
  description = "Name of the snapshots S3 bucket."
  value       = aws_s3_bucket.this["snapshots"].bucket
}

output "snapshots_bucket_arn" {
  description = "ARN of the snapshots S3 bucket."
  value       = aws_s3_bucket.this["snapshots"].arn
}

output "dr_backups_bucket_name" {
  description = "Name of the DR backups S3 bucket."
  value       = aws_s3_bucket.this["dr_backups"].bucket
}

output "dr_backups_bucket_arn" {
  description = "ARN of the DR backups S3 bucket."
  value       = aws_s3_bucket.this["dr_backups"].arn
}
