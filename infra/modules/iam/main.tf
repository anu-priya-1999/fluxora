locals {
  ecs_cluster_arn = "arn:aws:ecs:${var.aws_region}:${var.aws_account_id}:cluster/${var.ecs_cluster_name}"
  log_group_arns = [
    "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-api:log-stream:*",
    "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-web:log-stream:*",
    "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-workers:log-stream:*",
    "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-broker:log-stream:*"
  ]
  all_secret_arns = distinct(concat(var.api_secret_arns, var.worker_secret_arns))
}

# Confused-deputy protected ECS task trust policy
data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    sid     = "AllowEcsTasksAssumeRoleWithConfusedDeputyProtection"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [var.aws_account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:ecs:${var.aws_region}:${var.aws_account_id}:*"]
    }
  }
}

# ---------------------------------------------------------------------------
# 1. ECS Task Execution Role (Trusted Services: API, Web, Trusted Workers, Broker)
# ---------------------------------------------------------------------------

resource "aws_iam_role" "trusted_execution" {
  name               = "${var.name_prefix}-ecs-execution-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "trusted_execution" {
  # ecr:GetAuthorizationToken does not support resource-level restrictions in AWS IAM
  # (AWS ECR Service Authorization Reference confirms Resource "*" is required).
  statement {
    sid       = "EcrAuthTokenRequiredWildcard"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "EcrPullFluxoraImages"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage"
    ]
    resources = var.ecr_repository_arns
  }

  statement {
    sid    = "CloudWatchLogsWrite"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents"
    ]
    resources = local.log_group_arns
  }

  dynamic "statement" {
    for_each = length(local.all_secret_arns) > 0 ? [1] : []
    content {
      sid       = "SecretsManagerInjectAtStartup"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = local.all_secret_arns
    }
  }

  dynamic "statement" {
    for_each = var.kms_key_arn != null ? [1] : []
    content {
      sid       = "KmsDecryptSecretsAtStartup"
      effect    = "Allow"
      actions   = ["kms:Decrypt"]
      resources = [var.kms_key_arn]
    }
  }
}

resource "aws_iam_role_policy" "trusted_execution" {
  name   = "${var.name_prefix}-ecs-execution-policy"
  role   = aws_iam_role.trusted_execution.id
  policy = data.aws_iam_policy_document.trusted_execution.json
}

# ---------------------------------------------------------------------------
# 2. Analysis Task Execution Role (ECR Pull + CloudWatch Logs ONLY; NO secrets, NO KMS)
#    Note: The analysis task itself has NO taskRoleArn (omitted).
# ---------------------------------------------------------------------------

resource "aws_iam_role" "analysis_execution" {
  name               = "${var.name_prefix}-analysis-execution-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "analysis_execution" {
  # ecr:GetAuthorizationToken does not support resource-level restrictions in AWS IAM
  # (AWS ECR Service Authorization Reference confirms Resource "*" is required).
  statement {
    sid       = "EcrAuthTokenRequiredWildcard"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "EcrPullAnalysisImageOnly"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage"
    ]
    resources = var.ecr_repository_arns
  }

  statement {
    sid    = "CloudWatchLogsAnalysisOnly"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents"
    ]
    resources = ["arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/ecs/${var.name_prefix}-analysis:log-stream:*"]
  }
}

resource "aws_iam_role_policy" "analysis_execution" {
  name   = "${var.name_prefix}-analysis-execution-policy"
  role   = aws_iam_role.analysis_execution.id
  policy = data.aws_iam_policy_document.analysis_execution.json
}

# ---------------------------------------------------------------------------
# 3. API Task Role (Least privilege: S3 HeadBucket/GetObject, KMS, API Secrets)
# ---------------------------------------------------------------------------

resource "aws_iam_role" "api_task" {
  name               = "${var.name_prefix}-api-task-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "api_task" {
  statement {
    sid       = "SnapshotsBucketReadinessAndRead"
    effect    = "Allow"
    actions   = ["s3:ListBucket", "s3:GetBucketLocation"]
    resources = [var.snapshots_bucket_arn]
  }

  statement {
    sid       = "SnapshotsObjectRead"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${var.snapshots_bucket_arn}/*"]
  }

  dynamic "statement" {
    for_each = var.kms_key_arn != null ? [1] : []
    content {
      sid       = "KmsEnvelopeEncryptionForTelemetry"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
      resources = [var.kms_key_arn]
    }
  }

  dynamic "statement" {
    for_each = length(var.api_secret_arns) > 0 ? [1] : []
    content {
      sid       = "ApiSecretsRead"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = var.api_secret_arns
    }
  }
}

resource "aws_iam_role_policy" "api_task" {
  name   = "${var.name_prefix}-api-task-policy"
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task.json
}

# ---------------------------------------------------------------------------
# 4. Trusted Workers Task Role (ingest, impact, simulation, ai)
# ---------------------------------------------------------------------------

resource "aws_iam_role" "trusted_workers_task" {
  name               = "${var.name_prefix}-trusted-workers-task-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "trusted_workers_task" {
  statement {
    sid       = "SnapshotsBucketAccess"
    effect    = "Allow"
    actions   = ["s3:ListBucket", "s3:GetBucketLocation"]
    resources = [var.snapshots_bucket_arn, var.dr_backups_bucket_arn]
  }

  statement {
    sid       = "SnapshotsObjectsReadWrite"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${var.snapshots_bucket_arn}/*"]
  }

  statement {
    sid       = "DrBackupsObjectsWrite"
    effect    = "Allow"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${var.dr_backups_bucket_arn}/*"]
  }

  dynamic "statement" {
    for_each = var.kms_key_arn != null ? [1] : []
    content {
      sid       = "KmsEnvelopeAndS3Encryption"
      effect    = "Allow"
      actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
      resources = [var.kms_key_arn]
    }
  }

  dynamic "statement" {
    for_each = length(var.worker_secret_arns) > 0 ? [1] : []
    content {
      sid       = "WorkerSecretsRead"
      effect    = "Allow"
      actions   = ["secretsmanager:GetSecretValue"]
      resources = var.worker_secret_arns
    }
  }
}

resource "aws_iam_role_policy" "trusted_workers_task" {
  name   = "${var.name_prefix}-trusted-workers-task-policy"
  role   = aws_iam_role.trusted_workers_task.id
  policy = data.aws_iam_policy_document.trusted_workers_task.json
}

# ---------------------------------------------------------------------------
# 5. Trusted Broker Task Role (launches zero-taskRoleArn analysis tasks)
# ---------------------------------------------------------------------------

resource "aws_iam_role" "broker_task" {
  name               = "${var.name_prefix}-broker-task-role"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "broker_task" {
  statement {
    sid       = "BrokerReadSnapshots"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${var.snapshots_bucket_arn}/*"]
  }

  dynamic "statement" {
    for_each = var.kms_key_arn != null ? [1] : []
    content {
      sid       = "BrokerDecryptSnapshots"
      effect    = "Allow"
      actions   = ["kms:Decrypt"]
      resources = [var.kms_key_arn]
    }
  }

  # ecs:RunTask supports task-definition resource ARN + ecs:cluster condition key.
  statement {
    sid       = "BrokerRunAnalysisTask"
    effect    = "Allow"
    actions   = ["ecs:RunTask"]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.aws_account_id}:task-definition/${var.analysis_task_family}:*"]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [local.ecs_cluster_arn]
    }
  }

  # ecs:StopTask supports task resource ARN + ecs:cluster condition key.
  statement {
    sid       = "BrokerStopAnalysisTask"
    effect    = "Allow"
    actions   = ["ecs:StopTask"]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.aws_account_id}:task/${var.ecs_cluster_name}/*"]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [local.ecs_cluster_arn]
    }
  }

  # ecs:DescribeTasks supports task-level resource ARNs and the ecs:cluster condition key
  # per the AWS ECS Service Authorization Reference.
  statement {
    sid       = "BrokerDescribeClusterTasks"
    effect    = "Allow"
    actions   = ["ecs:DescribeTasks"]
    resources = ["arn:aws:ecs:${var.aws_region}:${var.aws_account_id}:task/${var.ecs_cluster_name}/*"]

    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [local.ecs_cluster_arn]
    }
  }

  # Broker may ONLY pass the analysis_execution role (never any taskRoleArn).
  statement {
    sid       = "BrokerPassAnalysisExecutionRoleOnly"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.analysis_execution.arn]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "broker_task" {
  name   = "${var.name_prefix}-broker-task-policy"
  role   = aws_iam_role.broker_task.id
  policy = data.aws_iam_policy_document.broker_task.json
}
