# Silo's first shared cell on Google Cloud (ENG-754, GC3). Written and priced; nothing here is applied
# until Tommy approves the monthly cost (GC8, ENG-759).
#
#   terraform init -backend-config="bucket=<state bucket>" -backend-config="prefix=cells/<cell id>"
#   terraform plan -var-file=launch.tfvars
#
# The state bucket is made by hand once per project (versioned, uniform access, in the cell's region);
# state holds generated passwords, so only the platform team may read it.

terraform {
  required_version = ">= 1.5"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.20, < 8.0"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = ">= 6.20, < 8.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    tls = {
      source  = "hashicorp/tls"
      version = "~> 4.0"
    }
  }

  backend "gcs" {}
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "google-beta" {
  project = var.project_id
  region  = var.region
}
