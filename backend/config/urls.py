from django.urls import path, re_path

from planner import views

urlpatterns = [
    path("api/health", views.health),
    path("api/config", views.config),
    path("api/plan", views.plan),
    path("api/plan/stream", views.plan_stream),
    path("api/prewarm", views.prewarm),
    path("api/heatmap", views.heatmap),
    path("api/stops", views.stops),
    re_path(r"^api/", views.api_not_found),
    path("", views.frontend_missing),
]
