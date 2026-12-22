# Regenerates BabyTracker.xcodeproj (the app plus its widget extension).
# Usage (from the ios folder):  gem install xcodeproj && ruby tools/generate_project.rb
#
# Signing (team, bundle ID) is not stored in the project: it comes from
# Config/Base.xcconfig and your own Config/Signing.local.xcconfig.
require 'xcodeproj'

root = File.expand_path('..', __dir__)
path = File.join(root, 'BabyTracker.xcodeproj')
project = Xcodeproj::Project.new(path)
ios = '17.0'

config_group = project.main_group.new_group('Config', 'Config')
base_xcconfig = config_group.new_reference('Base.xcconfig')
config_group.new_reference('Signing.local.xcconfig.example')

shared = project.main_group.new_group('Shared', 'Shared')
shared_refs = Dir.glob(File.join(root, 'Shared', '*.swift')).sort.map { |f| shared.new_reference(File.basename(f)) }

# ---------- the app ----------
app = project.new_target(:application, 'BabyTracker', :ios, ios)
app_group = project.main_group.new_group('BabyTracker', 'BabyTracker')
app_refs = Dir.glob(File.join(root, 'BabyTracker', '*.swift')).sort.map { |f| app_group.new_reference(File.basename(f)) }
app.add_file_references(app_refs + shared_refs)
app.add_resources([app_group.new_reference('Assets.xcassets'), app_group.new_reference('PrivacyInfo.xcprivacy')])
local_group = app_group.new_group('Local', 'Local')
local_refs = Dir.glob(File.join(root, 'BabyTracker', 'Local', '*.swift')).sort.map { |f| local_group.new_reference(File.basename(f)) }
app.add_file_references(local_refs)
# the add-on's web screens, bundled for Naplet used on its own (served as naplet://app/)
web = project.main_group.new_reference('../baby_tracker/app/static')
web.last_known_file_type = 'folder'
web.name = 'static'
app.add_resources([web])
app_group.new_reference('Info.plist')
app_group.new_reference('BabyTracker.entitlements')

# ---------- the widget ----------
widget = project.new_target(:app_extension, 'BabyTrackerWidget', :ios, ios)
widget_group = project.main_group.new_group('BabyTrackerWidget', 'BabyTrackerWidget')
widget_refs = Dir.glob(File.join(root, 'BabyTrackerWidget', '*.swift')).sort.map { |f| widget_group.new_reference(File.basename(f)) }
# the widget reads the on-phone database too (Naplet used on its own)
widget.add_file_references(widget_refs + shared_refs + local_refs.select { |r| %w[LocalStore.swift LocalAPI.swift SyncSchema.swift].include?(r.path) })
widget.add_resources([widget_group.new_reference('PrivacyInfo.xcprivacy')])
widget_group.new_reference('Info.plist')
widget_group.new_reference('BabyTrackerWidget.entitlements')

# embed the widget in the app
app.add_dependency(widget)
embed = app.new_copy_files_build_phase('Embed Foundation Extensions')
embed.symbol_dst_subfolder_spec = :plug_ins
embed.add_file_reference(widget.product_reference, true).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }

common = {
  'SWIFT_VERSION' => '5.0',
  'IPHONEOS_DEPLOYMENT_TARGET' => ios,
  'TARGETED_DEVICE_FAMILY' => '1',
  'CODE_SIGN_STYLE' => 'Automatic',
  'GENERATE_INFOPLIST_FILE' => 'YES',
  'ENABLE_PREVIEWS' => 'YES',
}

app.build_configurations.each do |c|
  c.base_configuration_reference = base_xcconfig
  s = c.build_settings
  s.merge!(common)
  s['PRODUCT_NAME'] = 'Baby Tracker'
  s['PRODUCT_BUNDLE_IDENTIFIER'] = '$(BT_BUNDLE_ID)'
  s['INFOPLIST_FILE'] = 'BabyTracker/Info.plist'
  s['CODE_SIGN_ENTITLEMENTS'] = 'BabyTracker/BabyTracker.entitlements'
  s['INFOPLIST_KEY_CFBundleDisplayName'] = 'Naplet'
  s['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  s['INFOPLIST_KEY_UISupportedInterfaceOrientations'] = 'UIInterfaceOrientationPortrait'
  s['INFOPLIST_KEY_UIApplicationSceneManifest_Generation'] = 'YES'
  s['ASSETCATALOG_COMPILER_APPICON_NAME'] = 'AppIcon'
  s['ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME'] = 'AccentColor'
  %w[DEVELOPMENT_TEAM MARKETING_VERSION CURRENT_PROJECT_VERSION INFOPLIST_KEY_UIMainStoryboardFile].each { |k| s.delete(k) }
end

widget.build_configurations.each do |c|
  c.base_configuration_reference = base_xcconfig
  s = c.build_settings
  s.merge!(common)
  s['PRODUCT_NAME'] = 'BabyTrackerWidget'
  s['PRODUCT_BUNDLE_IDENTIFIER'] = '$(BT_BUNDLE_ID).widget'
  s['INFOPLIST_FILE'] = 'BabyTrackerWidget/Info.plist'
  s['CODE_SIGN_ENTITLEMENTS'] = 'BabyTrackerWidget/BabyTrackerWidget.entitlements'
  s['INFOPLIST_KEY_CFBundleDisplayName'] = 'Naplet'
  s['SKIP_INSTALL'] = 'YES'
  s['LD_RUNPATH_SEARCH_PATHS'] = ['$(inherited)', '@executable_path/Frameworks', '@executable_path/../../Frameworks']
  %w[DEVELOPMENT_TEAM MARKETING_VERSION CURRENT_PROJECT_VERSION].each { |k| s.delete(k) }
end

project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, nil, launch_target: true)
scheme.save_as(path, 'BabyTracker', true)
puts "wrote #{path}"
