# ローカル用のスクリプト実行手順書

# クリップの追加は npm run clip:add で行う (scripts/clip/README.md)。

all:
	# 説明: 入力データを元に public/dataset の sounds.json と categories.json を更新するスクリプト
	npm run build:dataset
	# 説明: dataset/rss.yml から public/feed.rss と public/feed.json を作成するスクリプト
	npm run build:rss
	npm run fixlint

.PHONY: all

# 動画一覧の更新は GitHub Actions が毎日行う。手元で行うときだけ使う (Ruby が必要)。
update_sources:
	# 説明: チャンネルの動画情報から dataset/sources.yml を作成するスクリプト
	ruby scripts/search_list_to_yaml/update_sources_yaml.rb
	# 説明: チャンネルの動画情報から動画一覧ページのデータを作成するスクリプト
	ruby scripts/search_list_to_yaml/update_videolist_json.rb

.PHONY: update_sources

add:
	git add dataset
	git add src
	git add scripts/create_button_element

.PHONY: add

update_video_list:
	# 説明: チャンネルの動画情報から dataset/sources.yml を作成するスクリプト。ローカル用
	./scripts/get_youtube_channel_video_list/local.sh

.PHONY: update_video_list

rss_push_item:
	ruby -ryaml -rdate -e 'YAML.dump(YAML.load_file("dataset/rss.yml").push({url: "https://furen-button.github.io/furen-button/", title: "", source_url: "https://www.youtube.com/watch?v=", updated: "#{Date.today}"}).map { |d| d.transform_keys(&:to_s) }, File.open("dataset/rss.yml", "w"))'

.PHONY: rss_push_item

normalize_wav:
	./scripts/normalize_wav_files/normalize.sh
