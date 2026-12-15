.PHONY: all backend frontend desktop fmt test check

all: backend frontend

backend:
	go build -o irvc .

frontend:
	npm install --workspace=@irvc/ui --workspace=irvc-web && npm run build -w irvc-web

desktop:
	npm install --workspace=@irvc/ui --workspace=irvc-desktop && npm run ensure-electron -w irvc-desktop && npm run build -w irvc-desktop

fmt:
	goimports -w $$(find . -name '*.go' -not -path './node_modules/*' -not -path './packages/*/node_modules/*' -not -path './web/node_modules/*' -not -path './desktop/node_modules/*')
	npm run fmt -w @irvc/ui && npm run lint -w @irvc/ui
	npm run fmt -w irvc-web && npm run lint -w irvc-web
	if [ -d node_modules/electron ] || [ -d desktop/node_modules ]; then npm run fmt -w irvc-desktop && npm run lint -w irvc-desktop; fi

test:
	go test ./...
	npm run --if-present test -w irvc-web
	if [ -d node_modules/electron ] || [ -d desktop/node_modules ]; then npm run build -w irvc-desktop && npm test -w irvc-desktop; fi

check:
	@unfmt="$$(gofmt -l .)"; if [ -n "$$unfmt" ]; then printf "unformatted Go files:\n%s\n" "$$unfmt" >&2; exit 1; fi
	go vet ./...
	go test -race ./...
	npm run typecheck -w @irvc/ui && npm run lint -w @irvc/ui
	npm run typecheck -w irvc-web && npm run lint -w irvc-web
	if [ -d node_modules/electron ] || [ -d desktop/node_modules ]; then npm run typecheck -w irvc-desktop && npm run lint -w irvc-desktop; fi
	python3 scripts/check_hygiene.py
