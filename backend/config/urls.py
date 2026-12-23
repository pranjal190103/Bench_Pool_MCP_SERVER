from django.conf import settings
from django.contrib import admin
from django.urls import path

from talent import views

urlpatterns = [
    path("health", views.health, name="health"),
    path("preview", views.preview, name="preview"),
    path("mcp", views.mcp_endpoint, name="mcp"),
]

if settings.ADMIN_URL:
    admin.site.site_header = "VE Talent Connector"
    admin.site.site_title = "VE Talent Connector"
    urlpatterns.append(path(settings.ADMIN_URL, admin.site.urls))
