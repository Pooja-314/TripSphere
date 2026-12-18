from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql://trip:trip@localhost:5432/tripsphere"
    internal_api_key: str = "dev-internal-key-change-me"
    cors_origins: str = "http://localhost:3000"
    db_pool_max: int = 10


settings = Settings()
